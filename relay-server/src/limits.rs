//! Small in-memory rate limiters and TTL caches used to keep the relay from
//! amplifying unauthenticated traffic onto plex.tv and TMDb.
//!
//! Both structures are bounded: a flood of distinct keys cannot grow them
//! without limit. A limiter that is full of live keys refuses new keys (fails
//! closed); a cache that is full evicts its oldest entry.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Sliding-window limiter: at most `max` hits per `window` for each key.
pub struct KeyedLimiter<K> {
    max: usize,
    window: Duration,
    max_keys: usize,
    hits: Mutex<HashMap<K, VecDeque<Instant>>>,
}

impl<K: Eq + Hash + Clone> KeyedLimiter<K> {
    pub fn new(max: usize, window: Duration, max_keys: usize) -> Self {
        Self {
            max,
            window,
            max_keys,
            hits: Mutex::new(HashMap::new()),
        }
    }

    /// Record a hit for `key`. Returns false (and records nothing) when the
    /// key is over its limit or the limiter is full of other live keys.
    pub fn check(&self, key: &K) -> bool {
        let now = Instant::now();
        let mut hits = self.hits.lock().unwrap_or_else(|e| e.into_inner());

        if !hits.contains_key(key) && hits.len() >= self.max_keys {
            let window = self.window;
            hits.retain(|_, q| q.back().is_some_and(|t| now.duration_since(*t) <= window));
            if hits.len() >= self.max_keys {
                return false;
            }
        }

        let queue = hits.entry(key.clone()).or_default();
        while queue
            .front()
            .is_some_and(|t| now.duration_since(*t) > self.window)
        {
            queue.pop_front();
        }
        if queue.len() >= self.max {
            return false;
        }
        queue.push_back(now);
        true
    }
}

/// Bounded cache whose entries expire `ttl` after insertion.
pub struct TtlCache<K, V> {
    ttl: Duration,
    max_entries: usize,
    entries: Mutex<HashMap<K, (V, Instant)>>,
}

impl<K: Eq + Hash + Clone, V: Clone> TtlCache<K, V> {
    pub fn new(ttl: Duration, max_entries: usize) -> Self {
        Self {
            ttl,
            max_entries,
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub fn get(&self, key: &K) -> Option<V> {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        match entries.get(key) {
            Some((value, at)) if at.elapsed() < self.ttl => Some(value.clone()),
            Some(_) => {
                entries.remove(key);
                None
            }
            None => None,
        }
    }

    pub fn insert(&self, key: K, value: V) {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if !entries.contains_key(&key) && entries.len() >= self.max_entries {
            let ttl = self.ttl;
            entries.retain(|_, (_, at)| at.elapsed() < ttl);
            if entries.len() >= self.max_entries {
                if let Some(oldest) = entries
                    .iter()
                    .min_by_key(|(_, (_, at))| *at)
                    .map(|(k, _)| k.clone())
                {
                    entries.remove(&oldest);
                }
            }
        }
        entries.insert(key, (value, Instant::now()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limiter_caps_each_key_independently() {
        let limiter = KeyedLimiter::new(2, Duration::from_secs(60), 10);
        assert!(limiter.check(&"a"));
        assert!(limiter.check(&"a"));
        assert!(!limiter.check(&"a"));
        assert!(limiter.check(&"b"));
    }

    #[test]
    fn limiter_refuses_new_keys_when_full_of_live_keys() {
        let limiter = KeyedLimiter::new(5, Duration::from_secs(60), 2);
        assert!(limiter.check(&1));
        assert!(limiter.check(&2));
        assert!(!limiter.check(&3));
        assert!(limiter.check(&1));
    }

    #[test]
    fn limiter_window_expires() {
        let limiter = KeyedLimiter::new(1, Duration::from_millis(20), 10);
        assert!(limiter.check(&"a"));
        assert!(!limiter.check(&"a"));
        std::thread::sleep(Duration::from_millis(40));
        assert!(limiter.check(&"a"));
    }

    #[test]
    fn cache_expires_and_evicts_oldest_when_full() {
        let cache = TtlCache::new(Duration::from_millis(30), 2);
        cache.insert("a", 1);
        std::thread::sleep(Duration::from_millis(2));
        cache.insert("b", 2);
        cache.insert("c", 3);
        assert_eq!(cache.get(&"a"), None, "oldest entry evicted");
        assert_eq!(cache.get(&"b"), Some(2));
        assert_eq!(cache.get(&"c"), Some(3));
        std::thread::sleep(Duration::from_millis(40));
        assert_eq!(cache.get(&"b"), None, "entry expired");
    }
}
