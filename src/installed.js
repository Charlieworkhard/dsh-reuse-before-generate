import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const execFileAsync = promisify(execFile);

const PYTHON_SCRIPT = [
  "import importlib.metadata as m, json",
  "names = sorted({(d.metadata.get('Name') or '').lower() for d in m.distributions() if d.metadata.get('Name')})",
  "print(json.dumps(names))",
].join("\n");

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function findPython(root) {
  const candidates = [];
  if (root) {
    candidates.push(
      join(root, ".venv", "Scripts", "python.exe"),
      join(root, ".venv", "bin", "python"),
    );
  }
  if (process.env.VIRTUAL_ENV) {
    candidates.push(
      join(process.env.VIRTUAL_ENV, "Scripts", "python.exe"),
      join(process.env.VIRTUAL_ENV, "bin", "python"),
    );
  }
  candidates.push("python", "python3");
  for (const candidate of candidates) {
    if (
      candidate === "python" ||
      candidate === "python3" ||
      (await exists(candidate))
    ) {
      return candidate;
    }
  }
  return null;
}

async function pythonPackages(root) {
  const python = await findPython(root);
  if (!python) return [];
  try {
    const { stdout } = await execFileAsync(python, ["-c", PYTHON_SCRIPT], {
      cwd: root || undefined,
      timeout: 5000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function nodePackages(root) {
  if (!root) return [];
  const nodeModules = join(root, "node_modules");
  try {
    const entries = await readdir(nodeModules, { withFileTypes: true });
    const names = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === ".bin") continue;
      if (entry.name.startsWith("@")) {
        try {
          const scoped = await readdir(join(nodeModules, entry.name), {
            withFileTypes: true,
          });
          for (const child of scoped) {
            if (child.isDirectory()) names.push(`${entry.name}/${child.name}`);
          }
        } catch {
          // Ignore an incomplete scope directory.
        }
      } else {
        names.push(entry.name);
      }
      if (names.length >= 120) break;
    }
    return names;
  } catch {
    return [];
  }
}

/**
 * Read the active project's installed Python/Node package names. This is
 * intentionally best-effort and time-bounded: a judge that knows about a
 * preinstalled library such as rich can avoid a redundant registry search.
 */
export async function collectInstalledPackages(cwd) {
  const [python, node] = await Promise.all([
    pythonPackages(cwd),
    nodePackages(cwd),
  ]);
  return [...new Set([...python, ...node])].slice(0, 160);
}
