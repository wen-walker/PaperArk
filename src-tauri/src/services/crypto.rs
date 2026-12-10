use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use pbkdf2::pbkdf2_hmac;
use rand::Rng;
use sha2::Sha256;

/// Derive a 256-bit key from a machine-specific fingerprint + salt.
fn derive_key(salt: &[u8], fingerprint: &str) -> [u8; 32] {
    let mut key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(fingerprint.as_bytes(), salt, 10000, &mut key);
    key
}

/// Build a simple machine fingerprint.
fn machine_fingerprint() -> String {
    let host = hostname::get()
        .map(|h| h.to_string_lossy().to_string())
        .unwrap_or_default();
    format!("paperark-{}", host)
}

/// Encrypt a plaintext string. Returns `base64(salt).base64(nonce).base64(ciphertext)`.
pub fn encrypt(plaintext: &str) -> Result<String, String> {
    let salt: [u8; 16] = rand::thread_rng().gen();
    let nonce_bytes: [u8; 12] = rand::thread_rng().gen();

    let key_bytes = derive_key(&salt, &machine_fingerprint());
    let key = Key::<Aes256Gcm>::from(key_bytes);
    let cipher = Aes256Gcm::new(&key);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| format!("Encryption failed: {}", e))?;

    Ok(format!(
        "{}.{}.{}",
        BASE64.encode(&salt),
        BASE64.encode(&nonce_bytes),
        BASE64.encode(&ciphertext)
    ))
}

/// Decrypt a string produced by `encrypt`.
pub fn decrypt(encoded: &str) -> Result<String, String> {
    let parts: Vec<&str> = encoded.splitn(3, '.').collect();
    if parts.len() != 3 {
        return Err("Invalid encrypted format".into());
    }

    let salt = BASE64.decode(parts[0]).map_err(|e| e.to_string())?;
    let nonce_bytes = BASE64.decode(parts[1]).map_err(|e| e.to_string())?;
    let ciphertext = BASE64.decode(parts[2]).map_err(|e| e.to_string())?;

    let key_bytes = derive_key(&salt, &machine_fingerprint());
    let key = Key::<Aes256Gcm>::from(key_bytes);
    let cipher = Aes256Gcm::new(&key);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let plaintext = cipher
        .decrypt(nonce, ciphertext.as_ref())
        .map_err(|e| format!("Decryption failed: {}", e))?;

    String::from_utf8(plaintext).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encrypt_decrypt() {
        let original = "sk-test-api-key-12345";
        let encrypted = encrypt(original).unwrap();
        let decrypted = decrypt(&encrypted).unwrap();
        assert_eq!(original, decrypted);
    }

    #[test]
    fn test_different_ciphertexts() {
        let original = "test-key";
        let e1 = encrypt(original).unwrap();
        let e2 = encrypt(original).unwrap();
        assert_ne!(e1, e2); // different salts/nonces
        assert_eq!(decrypt(&e1).unwrap(), original);
        assert_eq!(decrypt(&e2).unwrap(), original);
    }
}
