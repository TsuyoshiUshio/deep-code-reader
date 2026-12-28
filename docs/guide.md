# Deep Code Reader guide

[日本語](guide.ja.md) | [Back to the README](../README.md)

## Read and ask about code

1. Select a file in the file list.
2. Select one or more lines. Copy the selection, choose a preset question, or write your own.
   Minimize the question popup to read the code, then reopen it from the button at the bottom right. Close the popup to clear the selection.
3. Open the call graph to follow a call to its definition or see which other files call into the current file.

Markdown files open in **Preview** unless they have line changes, were deleted, or you specify a line range. Switch to **Code** to read the source. Preview loads local images from the active view, not remote images.

With no revision selected, questions use the saved file on disk. When a PR or commit is selected, questions use that revision. Deleted files use the previous revision. For more than 400 selected lines, Copilot receives a reference instead of the snippet.

## Browse a PR or commit

In a Git workspace, choose **PR** or **Commit** above the file filter. Filter the list or type a PR number or commit SHA and press Enter. For GitHub, sign in to the [GitHub CLI](https://cli.github.com/) with an account that can access the repository. Azure DevOps uses your clone's Git credentials and needs no extra tool. An SSH clone needs an HTTPS Git credential for the same Azure DevOps organization. The reader fetches missing PR objects without checking out the PR or changing refs, the index, or the working tree.

The tree starts with changed files. Select **All** to browse every file in the same revision without losing your place. Select **PR** or **Commit** again to return to changed files. **A**, **M**, **D**, and **R** mean added, modified, deleted, and renamed. A dot marks a collapsed folder that contains changes. Deleted files show their previous contents.

In **Code**, green rows show additions, blue rows show modifications, and a red line marks a deletion. Use the arrows beside the file details or press **Alt+↑** and **Alt+↓** to jump between changes.

Click the revision chip in the top bar to reopen the sidebar. Click the revision title to pick another revision. Use the **×** next to the title to return to the working tree. Copilot can open the canvas with `pr` or `commit`, or change the revision with `set_scope`.

## Read and reply to review comments

1. Open a PR or a GitHub commit. In **Code**, click the bubble beside a line number to open its threads. Click the bubble again to close them, or use a thread's header to close just that thread. The bubble beside the file details expands or collapses the file's threads.
2. Select **Review comments** beside the revision chip to find threads across the revision. Select **Show all** to include resolved threads. Threads without a visible line open in the list.
3. If the thread allows replies, write a reply and select **Reply** or press **Ctrl+Enter** (**Cmd+Enter** on macOS). Select **Resolve** or **Reopen** where available. If a reply fails, check the thread before sending the preserved draft again.

## Go to a definition

In **Code**, point at a function, method, class, or type name. If the name gets an underline, click it to open its definition. The arrows at the top left, or **Alt+←** and **Alt+→**, take you back to the line you left and forward again. From a line number, press **→** to reach the names on that line, then **Enter** to follow one.

A name is a link only when the reader finds exactly one definition for it, using the same rules as the call graph. The tooltip shows the destination. A dotted underline and **Matched by name** mark a match that needs checking: a built-in call such as `element.focus()` can point at your own `focus` method. Overloads, interface methods with several matching names, Go calls such as `pkg.Func()`, and libraries outside the workspace have no link. Variables and constants have none either.

## What the call graph can tell you

The graph uses syntax, not the compiler or runtime. It supports JavaScript, JSX, TypeScript, TSX, Python, C#, Bash, PowerShell, Go, and Java. **Resolved call** means the reader found one definition in the same file or through a supported import. **Matched by name** means it found one candidate by name in the same language family. Verify these matches before relying on them.

The reader follows relative ES module imports, static Python module imports, and literal Bash and PowerShell source paths. It does not follow CommonJS `require`, package exports, re-exports, dynamic imports, compiler aliases, or runtime dispatch. It cannot reliably account for overloads or shadowed names. Go, Java, and C# do not have import-aware cross-file resolution.

The file tree lists up to 20,000 files. In a revision, all changed paths stay listed even if they exceed that limit. The graph indexes up to 3,000 parseable files, starting near the selected file, and can include unchanged files from the active revision. It skips minified files and files larger than 1 MiB. The file view does not open files larger than 2 MiB and shows files larger than 400 KiB without syntax highlighting.

## Install from a checkout

The built extension is committed, so installing needs no npm step. Substitute your checkout's absolute path for `<path>`.

```sh
copilot plugin marketplace add "<path>"
copilot plugin install deep-code-reader@deep-code-reader
```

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
