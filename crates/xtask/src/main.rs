use anyhow::{Result, bail};
use std::{env, path::Path};

mod web;
mod wiki;

fn main() -> Result<()> {
    env::set_current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))?;
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [cmd] if cmd == "web" => web::build(true),
        [cmd, flag] if cmd == "web" && flag == "--debug" => web::build(false),
        [cmd] if cmd == "wiki" => wiki::run(None),
        [cmd, dest] if cmd == "wiki" => wiki::run(Some(Path::new(dest))),
        _ => bail!("usage: cargo run -p xtask -- web [--debug] | wiki [checkout]"),
    }
}
