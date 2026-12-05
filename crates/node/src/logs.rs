//! Keeps the most recent log lines in memory so the panel can show them.

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex};

use smartdns_shared::LogLine;
use tracing::field::{Field, Visit};
use tracing::{Event, Subscriber};
use tracing_subscriber::layer::{Context, Layer};

const KEEP: usize = 1000;

#[derive(Clone, Default)]
pub struct LogRing {
    inner: Arc<Mutex<(u64, VecDeque<LogLine>)>>,
}

impl LogRing {
    /// Lines with a sequence number above `after`, oldest first.
    pub fn after(&self, after: u64) -> Vec<LogLine> {
        let g = self.inner.lock().unwrap();
        g.1.iter().filter(|l| l.seq > after).cloned().collect()
    }

    fn push(&self, level: String, message: String) {
        let mut g = self.inner.lock().unwrap();
        g.0 += 1;
        let seq = g.0;
        if g.1.len() == KEEP {
            g.1.pop_front();
        }
        g.1.push_back(LogLine {
            seq,
            at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0),
            level,
            message,
        });
    }
}

#[derive(Default)]
struct Text {
    message: String,
    fields: String,
}

impl Visit for Text {
    fn record_debug(&mut self, f: &Field, v: &dyn std::fmt::Debug) {
        if f.name() == "message" {
            let _ = write!(self.message, "{v:?}");
        } else {
            let _ = write!(self.fields, " {}={v:?}", f.name());
        }
    }

    fn record_str(&mut self, f: &Field, v: &str) {
        if f.name() == "message" {
            self.message.push_str(v);
        } else {
            let _ = write!(self.fields, " {}={v}", f.name());
        }
    }
}

impl<S: Subscriber> Layer<S> for LogRing {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let mut t = Text::default();
        event.record(&mut t);
        self.push(
            event.metadata().level().to_string(),
            format!("{}{}", t.message, t.fields),
        );
    }
}
