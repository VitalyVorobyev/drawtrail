//! PINs of adult profiles (ADR 0007): a guard against accidents, stored as a salted Argon2id hash.

use argon2::Argon2;

use crate::error::ApiError;

/// Stored form: `argon2id-v1$<salt hex>$<hash hex>`, hashed with the crate's default parameters.
const SCHEME: &str = "argon2id-v1";
const SALT_LEN: usize = 16;
const HASH_LEN: usize = 32;

/// A PIN is 4 to 8 digits.
pub fn is_valid(pin: &str) -> bool {
    (4..=8).contains(&pin.len()) && pin.bytes().all(|b| b.is_ascii_digit())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&text[index..index + 2], 16).ok())
        .collect()
}

fn derive(pin: &str, salt: &[u8]) -> Result<[u8; HASH_LEN], argon2::Error> {
    let mut out = [0u8; HASH_LEN];
    Argon2::default().hash_password_into(pin.as_bytes(), salt, &mut out)?;
    Ok(out)
}

fn hash_blocking(pin: &str) -> Result<String, String> {
    let mut salt = [0u8; SALT_LEN];
    getrandom::fill(&mut salt).map_err(|err| err.to_string())?;
    let hash = derive(pin, &salt).map_err(|err| err.to_string())?;
    Ok(format!("{SCHEME}${}${}", hex(&salt), hex(&hash)))
}

fn verify_blocking(pin: &str, stored: &str) -> Result<bool, String> {
    let mut parts = stored.split('$');
    let (Some(SCHEME), Some(salt), Some(hash), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err("unknown PIN hash format".to_owned());
    };
    let (Some(salt), Some(expected)) = (unhex(salt), unhex(hash)) else {
        return Err("malformed PIN hash".to_owned());
    };
    let actual = derive(pin, &salt).map_err(|err| err.to_string())?;
    // Compare without stopping at the first difference.
    let difference = actual
        .iter()
        .zip(&expected)
        .fold(actual.len() ^ expected.len(), |acc, (a, b)| {
            acc | usize::from(a ^ b)
        });
    Ok(difference == 0)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|err| ApiError::internal("pin", err))?
        .map_err(|err| ApiError::internal("pin", err))
}

/// Hashes a PIN with a fresh random salt. Deliberately slow, so it runs off the async threads.
pub async fn hash(pin: String) -> Result<String, ApiError> {
    blocking(move || hash_blocking(&pin)).await
}

/// Whether `pin` is the PIN behind a stored hash.
pub async fn verify(pin: String, stored: String) -> Result<bool, ApiError> {
    blocking(move || verify_blocking(&pin, &stored)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_short_digit_strings() {
        assert!(is_valid("1234"));
        assert!(is_valid("12345678"));
        for bad in ["", "123", "123456789", "12a4", "١٢٣٤", " 1234"] {
            assert!(!is_valid(bad), "{bad}");
        }
    }

    #[test]
    fn a_hash_verifies_its_pin_only_and_is_salted() {
        let first = hash_blocking("1234").unwrap();
        let second = hash_blocking("1234").unwrap();
        assert_ne!(first, second);
        assert!(!first.contains("1234"));
        assert_eq!(verify_blocking("1234", &first), Ok(true));
        assert_eq!(verify_blocking("1234", &second), Ok(true));
        assert_eq!(verify_blocking("1235", &first), Ok(false));
    }

    #[test]
    fn a_damaged_hash_is_an_error_not_a_match() {
        assert!(verify_blocking("1234", "").is_err());
        assert!(verify_blocking("1234", "plain$00$00$00").is_err());
        assert!(verify_blocking("1234", "argon2id-v1$zz$00").is_err());
    }
}
