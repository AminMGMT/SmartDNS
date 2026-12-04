//! Process-wide counters and per-user traffic accounting.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use smartdns_shared::{Traffic, UsageReport};

#[derive(Default)]
pub struct Stats {
    pub dns_queries: AtomicU64,
    pub dns_refused: AtomicU64,
    pub cache_hits: AtomicU64,
    pub relay_active: AtomicU64,
    pub relay_total: AtomicU64,
    pub relay_refused: AtomicU64,
}

impl Stats {
    pub fn inc(c: &AtomicU64) {
        c.fetch_add(1, Ordering::Relaxed);
    }
}

#[derive(Default)]
pub struct Counters {
    pub up: AtomicU64,
    pub down: AtomicU64,
}

/// Cumulative per-user traffic since process start, tagged with an epoch that is
/// new on every start (see docs/ARCHITECTURE.md §5.3).
pub struct Usage {
    pub epoch: String,
    pub started: Instant,
    users: Mutex<HashMap<i64, Arc<Counters>>>,
}

impl Usage {
    pub fn new() -> Self {
        let epoch: [u8; 8] = rand::random();
        Self {
            epoch: hex::encode(epoch),
            started: Instant::now(),
            users: Mutex::new(HashMap::new()),
        }
    }

    pub fn counters(&self, user: i64) -> Arc<Counters> {
        self.users.lock().unwrap().entry(user).or_default().clone()
    }

    pub fn report(&self) -> UsageReport {
        let users = self
            .users
            .lock()
            .unwrap()
            .iter()
            .map(|(id, c)| {
                (
                    *id,
                    Traffic {
                        up: c.up.load(Ordering::Relaxed),
                        down: c.down.load(Ordering::Relaxed),
                    },
                )
            })
            .collect();
        UsageReport {
            epoch: self.epoch.clone(),
            users,
        }
    }
}
