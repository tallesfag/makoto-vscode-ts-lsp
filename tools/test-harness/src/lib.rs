use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
pub fn quote(value: &str) -> String {
    let mut out = String::from("\"");
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if ch < ' ' => out.push_str(&format!("\\u{:04x}", ch as u32)),
            ch => out.push(ch),
        }
    }
    out.push('"');
    out
}
pub fn passed_count(output: &str) -> usize {
    output
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("test result: ok. ") {
                return rest.split_whitespace().next()?.parse::<usize>().ok();
            }
            let mut words = line.split_whitespace();
            let number = words.next()?.parse::<usize>().ok()?;
            (words.next()? == "pass").then_some(number)
        })
        .sum()
}
pub fn timeout_seconds(value: Option<&str>) -> Result<u64, String> {
    let number = value
        .unwrap_or("300")
        .parse::<u64>()
        .map_err(|_| "CI_TIMEOUT_SECONDS must be an integer".to_owned())?;
    if (1..=3600).contains(&number) {
        Ok(number)
    } else {
        Err("CI_TIMEOUT_SECONDS must be between 1 and 3600".to_owned())
    }
}
fn atomic_write(path: &Path, bytes: &[u8], token: &str) -> io::Result<()> {
    let temporary = path.with_extension(format!("{token}.tmp"));
    fs::write(&temporary, bytes)?;
    fs::rename(temporary, path)
}
fn collect_sources(root: &Path, directory: &Path, files: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let kind = entry.file_type()?;
        if kind.is_symlink()
            || [
                ".git",
                ".agents",
                "target",
                "node_modules",
                "logs",
                "prototypes",
            ]
            .contains(&name.as_ref())
        {
            continue;
        }
        if kind.is_dir() {
            collect_sources(root, &path, files)?;
        } else if [
            "rs", "toml", "lock", "sh", "ts", "tsx", "json", "md", "yml", "yaml",
        ]
        .contains(&path.extension().and_then(|s| s.to_str()).unwrap_or(""))
        {
            files.push(
                path.strip_prefix(root)
                    .map_err(io::Error::other)?
                    .to_path_buf(),
            );
        }
    }
    Ok(())
}
fn source_sha256(root: &Path) -> io::Result<String> {
    let mut files = Vec::new();
    collect_sources(root, root, &mut files)?;
    files.sort();
    let mut child = Command::new("sha256sum")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    {
        let mut input = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("hash stdin unavailable"))?;
        for file in files {
            let bytes = fs::read(root.join(&file))?;
            input.write_all(file.to_string_lossy().as_bytes())?;
            input.write_all(&[0])?;
            input.write_all(&(bytes.len() as u64).to_le_bytes())?;
            input.write_all(&bytes)?;
        }
    }
    let output = child.wait_with_output()?;
    let hash = String::from_utf8_lossy(&output.stdout)
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_owned();
    if output.status.success() && hash.len() == 64 {
        Ok(hash)
    } else {
        Err(io::Error::other("source hashing failed"))
    }
}
pub struct Outcome {
    pub exit_code: i32,
    pub receipt: PathBuf,
}
pub fn run(
    root: &Path,
    name: &str,
    command: &[String],
    require_tests: bool,
    timeout: u64,
) -> io::Result<Outcome> {
    if !valid_name(name) || command.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid stage or missing command",
        ));
    }
    let logs = root.join("tests/logs");
    fs::create_dir_all(&logs)?;
    let started = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_nanos();
    let token = format!("{started}-{}", std::process::id());
    let directory = logs.join(format!("{token}-{name}"));
    fs::create_dir(&directory)?;
    let output_path = directory.join("output.log");
    let mut output = File::create(&output_path)?;
    let before = source_sha256(root);
    let clock = Instant::now();
    let mut code = 127;
    let mut reason = String::new();
    match &before {
        Err(error) => {
            reason = format!("Cannot fingerprint source: {error}");
            writeln!(output, "{reason}")?;
        }
        Ok(_) => {
            let result = Command::new("timeout")
                .arg("--kill-after=5s")
                .arg(format!("{timeout}s"))
                .args(command)
                .current_dir(root)
                .stdout(Stdio::from(output.try_clone()?))
                .stderr(Stdio::from(output.try_clone()?))
                .status();
            match result {
                Ok(status) => {
                    code = status.code().unwrap_or(128);
                }
                Err(error) => {
                    reason = format!("Cannot execute bounded command: {error}");
                    writeln!(output, "{reason}")?;
                }
            }
        }
    }
    output.flush()?;
    let text = fs::read_to_string(&output_path)
        .unwrap_or_else(|_| "<non-UTF8 output; see raw log>".to_owned());
    let count = passed_count(&text);
    if code == 0 && require_tests && count == 0 {
        code = 3;
        reason = "Command succeeded without any passing tests; empty suites are not validation"
            .to_owned();
    }
    let after = source_sha256(root);
    let source_unchanged = matches!((&before, &after), (Ok(a), Ok(b)) if a == b);
    if code == 0 && !source_unchanged {
        code = 4;
        reason = "Source changed during validation; rerun the saved suite".to_owned();
    }
    if !reason.is_empty() {
        writeln!(output, "{reason}")?;
    }
    let args = command
        .iter()
        .map(|s| quote(s))
        .collect::<Vec<_>>()
        .join(", ");
    let source = before
        .as_ref()
        .map(|s| quote(s))
        .unwrap_or("null".to_owned());
    let record = format!(
        "{{\n  \"stage\": {},\n  \"status\": {},\n  \"exit_code\": {code},\n  \"started_unix_ns\": {started},\n  \"elapsed_ms\": {},\n  \"cwd\": {},\n  \"command\": [{args}],\n  \"source_sha256\": {source},\n  \"source_unchanged\": {source_unchanged},\n  \"passed_tests\": {count},\n  \"require_tests\": {require_tests},\n  \"reason\": {},\n  \"output\": {}\n}}\n",
        quote(name),
        quote(if code == 0 { "passed" } else { "failed" }),
        clock.elapsed().as_millis(),
        quote(&root.to_string_lossy()),
        quote(&reason),
        quote(&output_path.to_string_lossy())
    );
    let receipt = directory.join("result.json");
    fs::write(&receipt, &record)?;
    atomic_write(&logs.join("latest-run.json"), record.as_bytes(), &token)?;
    atomic_write(
        &logs.join(format!("latest-{name}.json")),
        record.as_bytes(),
        &token,
    )?;
    if code != 0 {
        atomic_write(&logs.join("latest-failure.json"), record.as_bytes(), &token)?;
    }
    println!(
        "{} {name}: {} (exit {code}, {count} passed tests)",
        if code == 0 { "PASS" } else { "FAIL" },
        output_path.display()
    );
    if code != 0 {
        for line in text
            .lines()
            .rev()
            .take(24)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            eprintln!("{line}");
        }
        if !reason.is_empty() {
            eprintln!("{reason}");
        }
    }
    Ok(Outcome {
        exit_code: code,
        receipt,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_are_bounded() {
        assert!(valid_name("ci-unit_2"));
        for name in ["", "../unit", "a/b", "unit;exit", "unit test"] {
            assert!(!valid_name(name));
        }
        assert!(!valid_name(&"a".repeat(81)));
    }
    #[test]
    fn json_strings_escape_controls() {
        assert_eq!(quote("a\"\\\n\t\u{1}"), "\"a\\\"\\\\\\n\\t\\u0001\"");
    }
    #[test]
    fn rust_summaries_count_only_passes() {
        assert_eq!(
            passed_count("running 20 tests\ntest result: ok. 4 passed; 0 failed; 16 ignored\n"),
            4
        );
    }
    #[test]
    fn bun_summaries_are_supported() {
        assert_eq!(passed_count(" 7 pass\n 0 fail\n"), 7);
    }
    #[test]
    fn zero_or_missing_tests_are_empty() {
        assert_eq!(passed_count("test result: ok. 0 passed; 0 failed\n"), 0);
        assert_eq!(passed_count("build succeeded"), 0);
    }
    #[test]
    fn multiple_summaries_accumulate() {
        assert_eq!(
            passed_count("test result: ok. 2 passed; 0 failed\n3 pass\n"),
            5
        );
    }
    #[test]
    fn deadlines_are_bounded() {
        assert_eq!(timeout_seconds(None).unwrap(), 300);
        for value in ["0", "3601", "-1", "bad"] {
            assert!(timeout_seconds(Some(value)).is_err());
        }
    }
}
