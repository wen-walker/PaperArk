/// Extract the first 4-digit year (1900–2100) from a string.
pub fn extract_year(s: &str) -> Option<i64> {
    if s.is_empty() {
        return None;
    }
    // Try common date separators first
    if let Some(y) = s.split(&['-', '/', ' ', ',', '.'][..]).next() {
        if y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(n) = y.parse::<i64>() {
                if (1900..=2100).contains(&n) {
                    return Some(n);
                }
            }
        }
    }
    // Scan for consecutive 4-digit groups
    let bs = s.as_bytes();
    for i in 0..bs.len().saturating_sub(3) {
        if bs[i].is_ascii_digit()
            && bs[i + 1].is_ascii_digit()
            && bs[i + 2].is_ascii_digit()
            && bs[i + 3].is_ascii_digit()
        {
            let y = ((bs[i] - b'0') as i64) * 1000
                + ((bs[i + 1] - b'0') as i64) * 100
                + ((bs[i + 2] - b'0') as i64) * 10
                + ((bs[i + 3] - b'0') as i64);
            if (1900..=2100).contains(&y) {
                return Some(y);
            }
        }
    }
    None
}
