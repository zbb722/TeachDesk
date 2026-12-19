// Lightweight dev-only performance instrumentation gated by TEACHDESK_PERF=1.
// Never records API keys, screenshots, raw accessibility trees, or private window titles.
use serde_json::{json, Value};
use std::{
    env,
    sync::LazyLock,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

static ENABLED: LazyLock<bool> = LazyLock::new(|| {
    env::var("TEACHDESK_PERF")
        .ok()
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
});

pub fn enabled() -> bool {
    *ENABLED
}

pub struct Span {
    name: &'static str,
    start: Option<Instant>,
}

impl Span {
    pub fn start(name: &'static str) -> Self {
        Self {
            name,
            start: if enabled() {
                Some(Instant::now())
            } else {
                None
            },
        }
    }

    pub fn finish(self, meta: Value) {
        if let Some(start) = self.start {
            let ms = start.elapsed().as_secs_f64() * 1000.0;
            let ts = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            eprintln!(
                "[TEACHDESK_PERF] {}",
                json!({
                    "ts": ts,
                    "span": self.name,
                    "ms": (ms * 100.0).round() / 100.0,
                    "meta": meta
                })
            );
        }
    }
}
