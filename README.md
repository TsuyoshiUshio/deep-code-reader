# Deep Code Reader

[日本語](README.ja.md)

Deep Code Reader is a GitHub Copilot App canvas for reading the code in your session. Browse files with syntax highlighting, copy selected lines with their file reference, or ask Copilot about those lines in English or Japanese. Use the per-file call graph to jump to callers and callees.

## Install from a checkout

The built extension is committed, so installing needs no npm step. Substitute your checkout's absolute path for `<path>`.

```sh
copilot plugin marketplace add "<path>"
copilot plugin install deep-code-reader@deep-code-reader
```

After installation, start or reload a Copilot App session. Ask Copilot to open **Deep Code Reader**. It starts in the session's working directory. You can also ask it to open a specific file and line range.

## Read and ask about code

1. Select a file in the file list.
2. Select one or more lines. Copy the selection, choose a preset question, or write your own.
   Minimize the question popup to read the code, then reopen it from the button at the bottom right. Close the popup to clear the selection.
3. Open the call graph to follow a call to its definition or see which other files call into the current file.

Markdown files open in **Preview** unless you specify a line range. Switch to **Code** to read the source. Preview shows images from the workspace. It does not load remote images.

An ask uses the current file on disk, not editor changes that have not been saved. For more than 400 selected lines, Copilot receives the file and line reference instead of the snippet.

## What the call graph can tell you

The graph uses syntax, not the compiler or runtime. It supports JavaScript, JSX, TypeScript, TSX, Python, C#, Bash, PowerShell, Go, and Java. **Resolved** means the reader found one definition in the same file or through a supported import. **Name match** means it found one candidate by name in the same language family. Verify name matches before relying on them.

The reader follows relative ES module imports, static Python module imports, and literal Bash and PowerShell source paths. It does not follow CommonJS `require`, package exports, re-exports, dynamic imports, compiler aliases, or runtime dispatch. It cannot reliably account for overloads or shadowed names. Go, Java, and C# do not have import-aware cross-file resolution.

The reader lists up to 20,000 workspace files and indexes up to 3,000 parseable files, starting near the selected file. The graph skips minified files and files larger than 1 MiB. The file view does not open files larger than 2 MiB and shows files larger than 400 KiB without syntax highlighting.

## Develop locally

Development needs Node.js 22 or later. The UI tests need Microsoft Edge.

```sh
npm ci
npm test
npm run dev -- "<workspace>"
npm run build
node test/bundle-smoke.mjs
```

Open the URL printed by `npm run dev`. Pass `--port N` after the workspace path to choose a port. Ask requests print to the terminal in dev mode.

The output is `extensions/deep-code-reader`. Commit it with the source change that produced it. Run `node build.mjs --check` after committing to verify that the output in `HEAD` matches the source.
