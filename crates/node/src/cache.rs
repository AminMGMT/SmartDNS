//! Bounded, sharded response cache. Entries are stored as wire bytes and get
//! their TTLs aged and the client's query ID on the way out.

use std::collections::HashMap;
use std::hash::{BuildHasher, Hash, RandomState};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use hickory_proto::op::{Message, ResponseCode};
use hickory_proto::rr::{RData, Record, RecordType};

const SHARDS: usize = 16;

#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Key {
    pub name: String,
    pub qtype: u16,
    pub qclass: u16,
}

struct Entry {
    msg: Message,
    stored: Instant,
    ttl: u32,
}

pub struct Cache {
    shards: Vec<Mutex<HashMap<Key, Entry>>>,
    per_shard: usize,
    hasher: RandomState,
    min_ttl: u32,
    max_ttl: u32,
}

impl Cache {
    pub fn new(capacity: usize, min_ttl: u32, max_ttl: u32) -> Self {
        Self {
            shards: (0..SHARDS).map(|_| Mutex::new(HashMap::new())).collect(),
            per_shard: (capacity / SHARDS).max(16),
            hasher: RandomState::new(),
            min_ttl,
            max_ttl,
        }
    }

    fn shard(&self, key: &Key) -> &Mutex<HashMap<Key, Entry>> {
        &self.shards[(self.hasher.hash_one(key) as usize) % SHARDS]
    }

    /// A cached answer with TTLs reduced by its age, or `None`.
    pub fn get(&self, key: &Key, id: u16) -> Option<Message> {
        let shard = self.shard(key).lock().unwrap();
        let e = shard.get(key)?;
        let age = e.stored.elapsed().as_secs() as u32;
        if age >= e.ttl {
            return None;
        }
        let mut msg = e.msg.clone();
        drop(shard);
        msg.set_id(id);
        age_records(&mut msg, age);
        Some(msg)
    }

    pub fn put(&self, key: Key, msg: &Message) {
        let Some(ttl) = cache_ttl(msg) else { return };
        let ttl = ttl.clamp(self.min_ttl, self.max_ttl);
        if ttl == 0 {
            return;
        }
        let mut shard = self.shard(&key).lock().unwrap();
        if shard.len() >= self.per_shard {
            let now = Instant::now();
            shard.retain(|_, e| now.duration_since(e.stored) < Duration::from_secs(e.ttl as u64));
            if shard.len() >= self.per_shard {
                // Still full of live entries: drop an arbitrary half.
                let drop_n = shard.len() / 2;
                let victims: Vec<Key> = shard.keys().take(drop_n).cloned().collect();
                for k in victims {
                    shard.remove(&k);
                }
            }
        }
        shard.insert(
            key,
            Entry {
                msg: msg.clone(),
                stored: Instant::now(),
                ttl,
            },
        );
    }

    pub fn len(&self) -> usize {
        self.shards.iter().map(|s| s.lock().unwrap().len()).sum()
    }
}

/// How long a response may be cached: the smallest answer TTL, or for a
/// negative answer the SOA minimum. `None` for responses that must not be cached.
fn cache_ttl(msg: &Message) -> Option<u32> {
    match msg.response_code() {
        ResponseCode::NoError | ResponseCode::NXDomain => {}
        _ => return None,
    }
    if msg.truncated() {
        return None;
    }
    if let Some(min) = msg.answers().iter().map(Record::ttl).min() {
        return Some(min);
    }
    // Negative answer (NXDOMAIN or NODATA): RFC 2308.
    let soa = msg
        .name_servers()
        .iter()
        .find(|r| r.record_type() == RecordType::SOA)?;
    let min = match soa.data() {
        RData::SOA(s) => s.minimum(),
        _ => return None,
    };
    Some(min.min(soa.ttl()))
}

fn age_records(msg: &mut Message, age: u32) {
    let fix = |mut v: Vec<Record>| {
        for r in &mut v {
            let t = r.ttl().saturating_sub(age);
            r.set_ttl(t);
        }
        v
    };
    let a = fix(msg.take_answers());
    let n = fix(msg.take_name_servers());
    msg.insert_answers(a);
    msg.insert_name_servers(n);
}
