//! Prints what is at a point on the screen, the way click to snap finds it.
//!
//! GNOME Shell's Squint extension only answers a program named `squint`, so
//! copy the built example to a file of that name and run that:
//!
//!     cargo build --example element_at
//!     cp target/debug/examples/element_at /tmp/squint && /tmp/squint 400 300

fn main() {
    let args: Vec<i32> = std::env::args().skip(1).filter_map(|a| a.parse().ok()).collect();
    let [x, y] = args[..] else {
        eprintln!("usage: element_at X Y   (screen pixels)");
        std::process::exit(2);
    };
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
    let started = std::time::Instant::now();
    match runtime.block_on(squint_lib::elements::probe(x, y)) {
        Ok(Some((hit, text))) => {
            println!("{} ({} ms)", hit.app, started.elapsed().as_millis());
            for (i, level) in hit.levels.iter().enumerate() {
                let r = level.rect;
                println!("  {i}: {:>4},{:<4} {:>4}x{:<4} {:<14} {}", r.x, r.y, r.w, r.h, level.role, level.label);
            }
            println!("text of level 0:\n{text}");
        }
        Ok(None) => println!("nothing there"),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}
