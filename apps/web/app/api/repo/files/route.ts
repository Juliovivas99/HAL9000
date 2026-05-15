import { promises as fs } from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";

const DEFAULT_REPO_ROOT = path.resolve(process.cwd(), "../..");
const REPO_ROOT = path.resolve(process.env.HAL_REPO_ROOT ?? DEFAULT_REPO_ROOT);
const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  ".next",
  ".turbo",
  "dist",
  "build",
  "coverage",
]);
const MAX_ENTRIES = 400;

type RepoEntry = {
  name: string;
  path: string;
  type: "file" | "directory";
};

function normalizeRelativePath(value: string): string {
  return value
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join("/");
}

function getAbsoluteDirectory(relativePath: string): string {
  const absolute = path.resolve(REPO_ROOT, relativePath || ".");
  const inRepo = absolute === REPO_ROOT || absolute.startsWith(`${REPO_ROOT}${path.sep}`);
  if (!inRepo) {
    throw new Error("Path is outside repository root");
  }
  return absolute;
}

export async function GET(request: NextRequest) {
  const requestedPath = request.nextUrl.searchParams.get("path") ?? "";
  const relativePath = normalizeRelativePath(requestedPath);

  try {
    const absolutePath = getAbsoluteDirectory(relativePath);
    const stats = await fs.stat(absolutePath);
    if (!stats.isDirectory()) {
      return NextResponse.json({ error: "Requested path is not a directory." }, { status: 400 });
    }

    const dirents = await fs.readdir(absolutePath, { withFileTypes: true });
    const entries: RepoEntry[] = dirents
      .filter((entry) => {
        if (!entry.isDirectory()) return true;
        return !IGNORED_DIRECTORIES.has(entry.name);
      })
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .slice(0, MAX_ENTRIES)
      .map((entry) => ({
        name: entry.name,
        path: normalizeRelativePath(path.posix.join(relativePath, entry.name)),
        type: entry.isDirectory() ? "directory" : "file",
      }));

    const parentPath = relativePath
      ? (() => {
          const segments = relativePath.split("/").filter(Boolean);
          segments.pop();
          return segments.length > 0 ? segments.join("/") : "";
        })()
      : null;

    return NextResponse.json({
      rootLabel: path.basename(REPO_ROOT),
      path: relativePath,
      parentPath,
      entries,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load repository files.";
    const status = message.includes("outside repository root") ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
