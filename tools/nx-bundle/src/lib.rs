//! Siemens NX .prt -> STEP, using cadmpeg's NX decoder and STEP writer (Apache-2.0).
//! Built for the browser as wasm32-unknown-unknown with a tiny C-style interface:
//!   p = nx_alloc(len); copy the .prt into memory at p; status = nx_convert(p, len)
//!   then read nx_out_ptr()/nx_out_len(): the STEP text when status is 0, or an error
//!   message when status is 1 (2 = it is a Creo part, not NX). nx_flags(): bit 0 set when
//!   cadmpeg reported errors in what it rebuilt (the model may be missing faces).

use std::cell::RefCell;
use std::io::Cursor;

use cadmpeg_codec_nx::NxCodec;
use cadmpeg_codec_step::StepCodec;
use cadmpeg_core::decode::DecodeDepth;
use cadmpeg_ir::codec::write::{EncodeInput, Encoder};
use cadmpeg_ir::codec::{Codec, DecodeOptions};
use cadmpeg_ir::report::Severity;

pub struct Converted {
    pub step: Vec<u8>,
    pub incomplete: bool,
}

pub enum Failure {
    NotNx(String),
    Failed(String),
}

/// Convert the bytes of an NX part to STEP (AP214, the writer's default).
pub fn convert(prt: &[u8]) -> Result<Converted, Failure> {
    if prt.len() < 8 || &prt[..8] != b"SPLMSSTR" && !looks_like_cfb(prt) {
        if prt.starts_with(b"#UGC") {
            return Err(Failure::NotNx("This is a PTC Creo part, not Siemens NX.".into()));
        }
        return Err(Failure::NotNx("This file isn't a Siemens NX part.".into()));
    }
    let options = DecodeOptions { depth: DecodeDepth::Geometry, ..DecodeOptions::default() };
    let decoded = NxCodec
        .decode(&mut Cursor::new(prt), &options)
        .map_err(|e| Failure::Failed(format!("{e}")))?;
    let incomplete = decoded
        .report()
        .losses
        .iter()
        .any(|l| matches!(l.severity, Severity::Error | Severity::Blocking));
    let (ir, _report, fidelity) = decoded.into_parts();
    let plan = StepCodec::default()
        .plan(EncodeInput::new(&ir, Some(&fidelity)))
        .map_err(|e| Failure::Failed(format!("{e}")))?;
    let mut step = Vec::new();
    plan.write_to(&mut step).map_err(|e| Failure::Failed(format!("{e}")))?;
    Ok(Converted { step, incomplete })
}

/// Older NX parts are OLE compound files (the same container as old Office documents).
fn looks_like_cfb(b: &[u8]) -> bool {
    b.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])
}

// ---------- the browser interface ----------
thread_local! {
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static FLAGS: RefCell<u32> = const { RefCell::new(0) };
}

#[no_mangle]
pub extern "C" fn nx_alloc(len: usize) -> *mut u8 {
    let mut v = vec![0u8; len];
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr`/`len` must come from `nx_alloc` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn nx_convert(ptr: *mut u8, len: usize) -> u32 {
    let input = unsafe { Vec::from_raw_parts(ptr, len, len) };
    let (status, out, flags) = match convert(&input) {
        Ok(c) => (0, c.step, c.incomplete as u32),
        Err(Failure::NotNx(m)) => (2, m.into_bytes(), 0),
        Err(Failure::Failed(m)) => (1, m.into_bytes(), 0),
    };
    drop(input);
    OUT.with(|o| *o.borrow_mut() = out);
    FLAGS.with(|f| *f.borrow_mut() = flags);
    status
}

#[no_mangle]
pub extern "C" fn nx_out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn nx_out_len() -> usize {
    OUT.with(|o| o.borrow().len())
}

#[no_mangle]
pub extern "C" fn nx_flags() -> u32 {
    FLAGS.with(|f| *f.borrow())
}

/// Frees the output once the page has copied it.
#[no_mangle]
pub extern "C" fn nx_out_free() {
    OUT.with(|o| *o.borrow_mut() = Vec::new());
}
