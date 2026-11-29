use serde::Serialize;
use std::io;

pub(super) type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Serialize)]
#[serde(tag = "code", content = "message", rename_all = "camelCase")]
pub(super) enum Error {
    InvalidInput(&'static str),
    NotFound(&'static str),
    Conflict(&'static str),
    Storage(String),
    CredentialVault(String),
    Unavailable(String),
    Runtime(String),
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Storage(error.to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Self::Storage(error.to_string())
    }
}
