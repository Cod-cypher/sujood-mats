// Where the pipeline keeps what must survive between runs: the topic backlog, the log of
// rejected topics, and (later) performance reports.
//
// They live on a separate git branch, `seo-state`, checked out as a worktree in
// .seo-state/. That keeps them in the repository, readable on GitHub and backed up, while
// a change to them never touches `main` and so never redeploys the site.
//
//   npm run seo:state -- pull              check the branch out, or update it
//   npm run seo:state -- push "message"    commit and push what changed
//
// Without the worktree (a dry run on a developer's machine), files fall back to the
// untracked .seo-research/ folder and nothing is committed.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// SEO_STATE_BRANCH overrides the name, so the code can be tried against a throwaway branch.
export const STATE_BRANCH = process.env.SEO_STATE_BRANCH || "seo-state";
export const STATE_DIR = path.join(ROOT, process.env.SEO_STATE_DIR || ".seo-state");
const LOCAL_DIR = path.join(ROOT, ".seo-research");

const git = (args: string[], cwd = ROOT) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (args: string[], cwd = ROOT) => {
  try {
    return git(args, cwd);
  } catch {
    return undefined;
  }
};

/** True when the state branch is checked out here. */
export const hasState = () => existsSync(path.join(STATE_DIR, ".git"));

/** Full path of a state file: on the state branch when it is checked out, otherwise local. */
export function stateFile(name: string): string {
  const dir = hasState() ? STATE_DIR : LOCAL_DIR;
  mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  return path.join(dir, name);
}

/** Check out the state branch as a worktree, creating the branch if it does not exist yet. */
export function pullState(): void {
  tryGit(["fetch", "--quiet", "origin", STATE_BRANCH]);
  const remote = tryGit(["rev-parse", "--verify", "--quiet", `origin/${STATE_BRANCH}`]);
  if (!hasState()) {
    tryGit(["worktree", "prune"]);
    if (remote) {
      git(["worktree", "add", "--quiet", "-B", STATE_BRANCH, STATE_DIR, `origin/${STATE_BRANCH}`]);
    } else {
      // First use: an empty branch with no history in common with main.
      git(["worktree", "add", "--quiet", "--detach", STATE_DIR]);
      git(["checkout", "--quiet", "--orphan", STATE_BRANCH], STATE_DIR);
      tryGit(["rm", "-rf", "--quiet", "."], STATE_DIR);
      writeFileSync(
        path.join(STATE_DIR, "README.md"),
        "# SEO pipeline state\n\nWritten by the page pipeline (`scripts/seo-daily/` on `main`). Do not merge this branch.\n\n- `backlog.json`: topic candidates with their source, evidence and status\n- `rejected.jsonl`: topics that failed the quality gate twice, with the full report\n- `reports/`: performance reviews\n"
      );
      commit("Start the SEO state branch");
      git(["push", "--quiet", "-u", "origin", STATE_BRANCH], STATE_DIR);
    }
  } else if (remote) {
    git(["reset", "--quiet", "--hard", `origin/${STATE_BRANCH}`], STATE_DIR);
  }
}

function commit(message: string): boolean {
  git(["add", "-A"], STATE_DIR);
  if (!git(["status", "--porcelain"], STATE_DIR)) return false;
  git(["-c", "user.name=Sujood SEO bot", "-c", "user.email=seo-bot@users.noreply.github.com", "commit", "--quiet", "-m", message], STATE_DIR);
  return true;
}

/** Commit and push whatever changed on the state branch. */
export function pushState(message: string): void {
  if (!hasState()) throw new Error("the state branch is not checked out; run `npm run seo:state -- pull` first");
  if (commit(message)) git(["push", "--quiet", "origin", STATE_BRANCH], STATE_DIR);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, message] = process.argv.slice(2);
  if (action === "pull") {
    pullState();
    console.log(`seo state: ${STATE_BRANCH} checked out in ${path.relative(ROOT, STATE_DIR)}`);
  } else if (action === "push") {
    pushState(message || "Update SEO state");
    console.log("seo state: pushed");
  } else {
    console.error('usage: npm run seo:state -- pull | push "message"');
    process.exit(1);
  }
}
