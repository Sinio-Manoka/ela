use uuid::Uuid;

use super::error::Result;

pub(super) trait CredentialVault: Send + Sync {
    fn has_key(&self, id: Uuid) -> Result<bool>;
    fn load_key(&self, id: Uuid) -> Result<Option<String>>;
    fn store_key(&self, id: Uuid, key: &str) -> Result<()>;
    fn remove_key(&self, id: Uuid) -> Result<()>;
}

pub(super) struct SystemVault;

#[cfg(windows)]
mod windows {
    use std::{io, ptr};

    use windows_sys::Win32::{
        Foundation::ERROR_NOT_FOUND,
        Security::Credentials::{
            CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
            CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW,
        },
    };

    use super::{CredentialVault, Result, SystemVault, Uuid};
    use crate::backend::error::Error;

    impl CredentialVault for SystemVault {
        fn has_key(&self, id: Uuid) -> Result<bool> {
            Ok(read(id)?.is_some())
        }

        fn load_key(&self, id: Uuid) -> Result<Option<String>> {
            let Some(credential) = read(id)? else {
                return Ok(None);
            };
            // The allocation stays alive until the credential guard is dropped.
            let credential_data = unsafe { &*credential.0 };
            if credential_data.CredentialBlobSize == 0 || credential_data.CredentialBlob.is_null() {
                return Ok(None);
            }
            let bytes = unsafe {
                std::slice::from_raw_parts(
                    credential_data.CredentialBlob,
                    credential_data.CredentialBlobSize as usize,
                )
            };
            let key = std::str::from_utf8(bytes)
                .map_err(|_| Error::CredentialVault("The saved key is not valid text.".into()))?;
            Ok(Some(key.to_owned()))
        }

        fn store_key(&self, id: Uuid, key: &str) -> Result<()> {
            if key.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
                return Err(Error::InvalidInput(
                    "The API key exceeds the Windows vault limit.",
                ));
            }
            let mut target = target_name(id);
            let mut username: Vec<u16> = "Ela".encode_utf16().chain([0]).collect();
            let credential = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: target.as_mut_ptr(),
                CredentialBlobSize: key.len() as u32,
                CredentialBlob: key.as_ptr().cast_mut(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                UserName: username.as_mut_ptr(),
                ..Default::default()
            };
            // CredWriteW reads the buffers during the call and does not retain their pointers.
            if unsafe { CredWriteW(&credential, 0) } == 0 {
                return Err(Error::CredentialVault(
                    io::Error::last_os_error().to_string(),
                ));
            }
            Ok(())
        }

        fn remove_key(&self, id: Uuid) -> Result<()> {
            let target = target_name(id);
            // The target is NUL-terminated for the lifetime of the call.
            if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0
                && let Some(error) = last_error()
            {
                return Err(error);
            }
            Ok(())
        }
    }

    struct Credential(*mut CREDENTIALW);

    impl Drop for Credential {
        fn drop(&mut self) {
            // CredReadW owns the allocation until CredFree.
            unsafe { CredFree(self.0.cast()) };
        }
    }

    fn read(id: Uuid) -> Result<Option<Credential>> {
        let target = target_name(id);
        let mut credential = ptr::null_mut();
        // The target is NUL-terminated and the API initializes the out pointer on success.
        if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
            return last_error().map_or(Ok(None), Err);
        }
        Ok(Some(Credential(credential)))
    }

    fn target_name(id: Uuid) -> Vec<u16> {
        format!("com.ela.app/provider/{id}")
            .encode_utf16()
            .chain([0])
            .collect()
    }

    fn last_error() -> Option<Error> {
        let error = io::Error::last_os_error();
        (error.raw_os_error() != Some(ERROR_NOT_FOUND as i32))
            .then(|| Error::CredentialVault(error.to_string()))
    }
}

#[cfg(not(windows))]
impl CredentialVault for SystemVault {
    fn has_key(&self, _: Uuid) -> Result<bool> {
        Ok(false)
    }

    fn load_key(&self, _: Uuid) -> Result<Option<String>> {
        Ok(None)
    }

    fn store_key(&self, _: Uuid, _: &str) -> Result<()> {
        Err(super::error::Error::CredentialVault(
            "The provider credential vault is currently available on Windows.".into(),
        ))
    }

    fn remove_key(&self, _: Uuid) -> Result<()> {
        Ok(())
    }
}
