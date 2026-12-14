//! What `grabberx-smooth` (scripts/svpflow) and `grabberx-lsfg` (scripts/lsfg) do the same way: run one ffmpeg to
//! decode a video and another to encode the frames drawn, with raw frames on pipes between them.

use std::ffi::OsString;
use std::io::{PipeReader, PipeWriter};
use std::path::Path;
use std::process::{Child, Command};

/// Room for a 1080p frame, so the two ends of a pipe aren't woken for every few kilobytes.
#[cfg(windows)]
pub fn pipe() -> Result<(PipeReader, PipeWriter), String> {
    use std::os::windows::io::{FromRawHandle as _, OwnedHandle, RawHandle};

    const PIPE_BYTES: u32 = 4 << 20;
    unsafe extern "system" {
        fn CreatePipe(read: *mut RawHandle, write: *mut RawHandle, attributes: *const u8, size: u32) -> i32;
    }
    let (mut read, mut write) = (std::ptr::null_mut(), std::ptr::null_mut());
    // SAFETY: CreatePipe fills both handles when it succeeds, and each is owned once.
    unsafe {
        if CreatePipe(&mut read, &mut write, std::ptr::null(), PIPE_BYTES) == 0 {
            return Err(format!("cannot make a pipe: {}", std::io::Error::last_os_error()));
        }
        Ok((OwnedHandle::from_raw_handle(read).into(), OwnedHandle::from_raw_handle(write).into()))
    }
}

#[cfg(not(windows))]
pub fn pipe() -> Result<(PipeReader, PipeWriter), String> {
    std::io::pipe().map_err(|error| format!("cannot make a pipe: {error}"))
}

pub fn ffmpeg(exe: &Path, args: &[OsString]) -> Command {
    let mut command = Command::new(exe);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Splits `<decode arguments> --encode <encode arguments>`.
pub fn split_encode(mut decode: Vec<OsString>) -> Result<(Vec<OsString>, Vec<OsString>), String> {
    let split = decode.iter().position(|value| value == "--encode").ok_or("--encode is required")?;
    let encode = decode.split_off(split).split_off(1);
    Ok((decode, encode))
}

/// The encode arguments with `{size}` as the size of the frames drawn.
pub fn sized(encode: &[OsString], width: impl std::fmt::Display, height: impl std::fmt::Display) -> Vec<OsString> {
    let dimensions = OsString::from(format!("{width}x{height}"));
    encode.iter().map(|value| if value == "{size}" { dimensions.clone() } else { value.clone() }).collect()
}

/// Waits for the encoder, then ends the decoder. A reader that went away (`stopped`) is no failure.
pub fn finish(mut encoder: Child, mut decoder: Child, stopped: bool) -> Result<(), String> {
    let status = encoder.wait().map_err(|error| format!("the encoder: {error}"))?;
    decoder.kill().ok();
    decoder.wait().ok();
    if status.success() || stopped { Ok(()) } else { Err(format!("the encoder ended with {status}")) }
}
