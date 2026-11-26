use std::env;
fn main() {
    let mut args = env::args().skip(1).collect::<Vec<_>>();
    let require_tests = args.first().is_some_and(|a| a == "--require-tests");
    if require_tests {
        args.remove(0);
    }
    if args.len() < 3 || args[1] != "--" {
        eprintln!("usage: test-harness [--require-tests] STAGE -- COMMAND ARGS...");
        std::process::exit(2);
    }
    let timeout =
        match test_harness::timeout_seconds(env::var("CI_TIMEOUT_SECONDS").ok().as_deref()) {
            Ok(value) => value,
            Err(error) => {
                eprintln!("{error}");
                std::process::exit(2);
            }
        };
    let root = env::current_dir().expect("working directory unavailable");
    match test_harness::run(&root, &args[0], &args[2..], require_tests, timeout) {
        Ok(outcome) => std::process::exit(outcome.exit_code),
        Err(error) => {
            eprintln!("test harness failed: {error}");
            std::process::exit(2);
        }
    }
}
