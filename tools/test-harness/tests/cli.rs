use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
static NEXT: AtomicU64 = AtomicU64::new(0);
struct Workspace(PathBuf);
impl Workspace {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "emme-harness-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        fs::write(path.join("source.rs"), "fn original() {}\n").unwrap();
        Self(path)
    }
    fn invoke(&self, fixture: &str, require: bool, timeout: &str) -> std::process::Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_test-harness"));
        if require {
            command.arg("--require-tests");
        }
        command.arg("fixture").arg("--").arg("bash").arg(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures")
                .join(fixture),
        );
        command
            .current_dir(&self.0)
            .env("CI_TIMEOUT_SECONDS", timeout)
            .output()
            .unwrap()
    }
    fn latest(&self) -> String {
        fs::read_to_string(self.0.join("tests/logs/latest-run.json")).unwrap()
    }
}
impl Drop for Workspace {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
#[test]
fn successful_command_records_receipt_and_log() {
    let work = Workspace::new();
    assert!(work.invoke("pass.sh", true, "5").status.success());
    let receipt = work.latest();
    assert!(receipt.contains("\"exit_code\": 0"));
    assert!(receipt.contains("\"passed_tests\": 2"));
    assert!(receipt.contains("\"source_unchanged\": true"));
    assert!(!work.0.join("tests/logs/latest-failure.json").exists());
}
#[test]
fn failure_exit_code_and_history_survive_a_later_success() {
    let work = Workspace::new();
    assert_eq!(work.invoke("fail.sh", false, "5").status.code(), Some(7));
    let failure = fs::read_to_string(work.0.join("tests/logs/latest-failure.json")).unwrap();
    assert!(work.invoke("pass.sh", true, "5").status.success());
    assert_eq!(
        fs::read_to_string(work.0.join("tests/logs/latest-failure.json")).unwrap(),
        failure
    );
    assert_eq!(
        fs::read_dir(work.0.join("tests/logs"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().unwrap().is_dir())
            .count(),
        2
    );
}
#[test]
fn empty_suites_cannot_pass() {
    let work = Workspace::new();
    assert_eq!(work.invoke("empty.sh", true, "5").status.code(), Some(3));
    assert!(work.latest().contains("empty suites"));
}
#[test]
fn executable_errors_are_not_success() {
    let work = Workspace::new();
    assert!(!work.invoke("missing.sh", false, "5").status.success());
    assert!(work.0.join("tests/logs/latest-failure.json").exists());
}
#[test]
fn deadline_is_enforced() {
    let work = Workspace::new();
    assert_eq!(work.invoke("slow.sh", false, "1").status.code(), Some(124));
}
#[test]
fn source_edits_invalidate_the_receipt() {
    let work = Workspace::new();
    assert_eq!(work.invoke("mutate.sh", true, "5").status.code(), Some(4));
    assert!(work.latest().contains("\"source_unchanged\": false"));
}
#[test]
fn invalid_names_cannot_escape_log_directory() {
    let work = Workspace::new();
    let output = Command::new(env!("CARGO_BIN_EXE_test-harness"))
        .args(["../escape", "--", "true"])
        .current_dir(&work.0)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(!work.0.join("tests").exists());
}
fn copy_stage_script(work: &Workspace) -> PathBuf {
    let project = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf();
    let scripts = work.0.join("scripts");
    fs::create_dir(&scripts).unwrap();
    let target = scripts.join("ci.sh");
    fs::copy(project.join("scripts/ci.sh"), &target).unwrap();
    target
}
#[test]
fn stage_script_refuses_unimplemented_product_stages() {
    let work = Workspace::new();
    let script = copy_stage_script(&work);
    for stage in ["unit", "integration", "check", "build"] {
        let output = Command::new("bash")
            .arg(&script)
            .args(["--internal", stage])
            .current_dir(&work.0)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(2), "{stage}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains("NOT_IMPLEMENTED"),
            "{stage}"
        );
    }
}
#[test]
fn stage_script_rejects_unknown_internal_stage() {
    let work = Workspace::new();
    let script = copy_stage_script(&work);
    let output = Command::new("bash")
        .arg(script)
        .args(["--internal", "unknown"])
        .current_dir(&work.0)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&output.stderr).contains("unsupported internal stage"));
}
