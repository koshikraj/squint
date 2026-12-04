//! Development check for silent capture:
//! `cargo run --example grab_frame -- out.png token-file gst-registry.bin`
use std::{path::PathBuf, time::Instant};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut args = std::env::args().skip(1);
    let dest = PathBuf::from(args.next().expect("output path"));
    let token = PathBuf::from(args.next().expect("token file"));
    let registry = PathBuf::from(args.next().expect("gstreamer registry file"));
    for i in 1..=3 {
        let t = Instant::now();
        let result = squint_lib::screencast::grab_frame(&dest, &token, &registry).await;
        let dims = image::image_dimensions(&dest).ok();
        println!("capture {i}: {:?} in {} ms, size {dims:?}", result, t.elapsed().as_millis());
    }
}
