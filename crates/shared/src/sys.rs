//! CPU, memory, disk and network figures of the machine, read from /proc on
//! Linux. Other systems report nothing.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SystemInfo {
    /// Busy share of all CPUs since the previous reading, 0-100.
    pub cpu_percent: f32,
    pub cpus: u32,
    pub load1: f32,
    pub mem_total: u64,
    pub mem_used: u64,
    pub disk_total: u64,
    pub disk_used: u64,
    /// Bytes received and sent on all non-loopback interfaces since boot.
    pub net_rx: u64,
    pub net_tx: u64,
    pub uptime_secs: u64,
}

#[cfg(target_os = "linux")]
mod imp {
    use std::sync::Mutex;

    use super::SystemInfo;

    static LAST_CPU: Mutex<Option<(u64, u64)>> = Mutex::new(None);

    fn cpu_times() -> Option<(u64, u64)> {
        let s = std::fs::read_to_string("/proc/stat").ok()?;
        let line = s.lines().next()?.strip_prefix("cpu ")?;
        let v: Vec<u64> = line
            .split_whitespace()
            .filter_map(|x| x.parse().ok())
            .collect();
        let total: u64 = v.iter().take(8).sum();
        let idle = v.get(3).copied().unwrap_or(0) + v.get(4).copied().unwrap_or(0);
        Some((total, idle))
    }

    fn meminfo() -> Option<(u64, u64)> {
        let s = std::fs::read_to_string("/proc/meminfo").ok()?;
        let get = |k: &str| -> Option<u64> {
            let l = s.lines().find(|l| l.starts_with(k))?;
            Some(l.split_whitespace().nth(1)?.parse::<u64>().ok()? * 1024)
        };
        let total = get("MemTotal:")?;
        let avail = get("MemAvailable:").unwrap_or(0);
        Some((total, total.saturating_sub(avail)))
    }

    fn disk(path: &str) -> Option<(u64, u64)> {
        let c = std::ffi::CString::new(path).ok()?;
        let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c` is a valid C string and `st` a writable statvfs.
        if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
            return None;
        }
        let frsize = st.f_frsize as u64;
        let total = st.f_blocks as u64 * frsize;
        let free = st.f_bavail as u64 * frsize;
        Some((total, total.saturating_sub(free)))
    }

    fn net() -> (u64, u64) {
        let Ok(s) = std::fs::read_to_string("/proc/net/dev") else {
            return (0, 0);
        };
        s.lines()
            .skip(2)
            .filter_map(|l| {
                let (name, rest) = l.split_once(':')?;
                if name.trim() == "lo" {
                    return None;
                }
                let v: Vec<u64> = rest
                    .split_whitespace()
                    .filter_map(|x| x.parse().ok())
                    .collect();
                Some((*v.first()?, *v.get(8)?))
            })
            .fold((0, 0), |(a, b), (r, t)| (a + r, b + t))
    }

    pub fn read() -> Option<SystemInfo> {
        let (total, idle) = cpu_times()?;
        let cpu_percent = {
            let mut last = LAST_CPU.lock().unwrap();
            let (pt, pi) = last.unwrap_or((0, 0));
            *last = Some((total, idle));
            let (dt, di) = (total.saturating_sub(pt), idle.saturating_sub(pi));
            if dt == 0 {
                0.0
            } else {
                ((dt - di.min(dt)) as f32 / dt as f32 * 100.0 * 10.0).round() / 10.0
            }
        };
        let (mem_total, mem_used) = meminfo().unwrap_or((0, 0));
        let (disk_total, disk_used) = disk("/").unwrap_or((0, 0));
        let (net_rx, net_tx) = net();
        let load1 = std::fs::read_to_string("/proc/loadavg")
            .ok()
            .and_then(|s| s.split_whitespace().next()?.parse().ok())
            .unwrap_or(0.0);
        let uptime_secs = std::fs::read_to_string("/proc/uptime")
            .ok()
            .and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok())
            .unwrap_or(0.0) as u64;
        Some(SystemInfo {
            cpu_percent,
            cpus: std::thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(1),
            load1,
            mem_total,
            mem_used,
            disk_total,
            disk_used,
            net_rx,
            net_tx,
            uptime_secs,
        })
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    pub fn read() -> Option<super::SystemInfo> {
        None
    }
}

/// Current figures, or `None` where /proc is not available.
pub fn read() -> Option<SystemInfo> {
    imp::read()
}
