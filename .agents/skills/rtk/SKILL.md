---
name: rtk
description: >-
  Use RTK (Rust Token Killer) CLI proxy to condense terminal command outputs and reduce token
  consumption by 60%-90%. Use whenever running shell/terminal commands, checking token savings
  with rtk gain, or troubleshooting commands with rtk bypass.
---

# RTK (Rust Token Killer)

RTK is a command-line interface proxy designed specifically for AI coding agents. It intercepts terminal outputs (such as `git`, `cargo`, `npm`, `pytest`, `ls`, `gh`), strips out ANSI sequences, verbose progress bars, and redundant headers, and delivers compact, signal-rich output to the agent.

## Core Rules for Agents

### 1. Prefix External Terminal Commands with `rtk`
Always prefix command executions with `rtk`:
```bash
rtk git status
rtk git diff
rtk git log -n 5
rtk cargo check
rtk cargo test
rtk npm test
rtk npm run build
rtk pytest
rtk ls -la
```

In piped or chained commands, keep the prefix on each external utility:
```bash
rtk git add . && rtk git commit -m "feat: add user auth"
```

### 2. Do Not Prefix Shell Builtins
Do **NOT** prefix shell builtins, keywords, or compound syntax with `rtk`:
- `cd`, `echo`, `export`, `source`, `read`, `eval`, `test`, `[`, `printf`
Execute native shell builtins directly:
```bash
cd /path/to/dir
echo "export VAR=1" >> .env
```

### 3. Condensed Output is Complete
RTK condensed output retains all essential signals (exit status, file paths, failures, test results, line numbers). Treat it as the complete execution output. Do not run commands redundantly without `rtk` just to get more text.

### 4. Bypass Mode (`rtk bypass`)
If a command produces output that contradicts its exit code, is completely empty when critical output was expected, or is garbled:
```bash
rtk bypass <cmd>
# Example:
rtk bypass git diff
```
Alternatively, bypass via environment variable for one-off commands:
```bash
RTK_DISABLED=1 <cmd>
```

### 5. Token Savings Metrics
Monitor token economics and efficiency:
```bash
rtk gain            # Current session token savings
rtk gain --history  # Command-by-command historical savings
rtk discover        # Commands that could have been optimized
```
