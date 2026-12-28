![Deep Code Reader: read the code your agent wrote, without leaving the app](assets/readme/banner-en.png)

# Deep Code Reader

[日本語](README.ja.md) | [Install](#install) | [Guide](docs/guide.md)

Your agent wrote the code. Now you need to understand it.

Deep Code Reader is a canvas for the GitHub Copilot App that does one job: reading code. See what a PR or commit changed, open any other file in the repository, and ask Copilot about the lines in front of you. You stay in the app the whole time.

![A pull request in Deep Code Reader. Changed files are listed on the left, ten lines are selected, and one-click questions appear below them](assets/readme/code-en.png)

## Why another way to read code?

| | Read the changes | Read the rest of the repository | Ask AI |
|---|---|---|---|
| **Open VS Code** | It is hard to tell which lines belong to the PR or commit | Yes | An extra step to bring the code back to your session |
| **Open the PR or commit page** | Yes | Files outside the diff are awkward to reach | An extra step to bring the code back to your session |
| **Deep Code Reader** | Highlighted in the code | One click on **All** | One click on the selected lines |

## What you can do

### See the changes and the code around them

Code has syntax highlighting, and changed lines are marked in place. Pick a PR or commit to list its changed files. When you need context, select **All** to read the whole repository at that revision, with the changes still marked. It works with pull requests on GitHub and Azure DevOps.

### Read and reply to review comments

Open or collapse individual threads below the code. Reply to or resolve pull request threads where the host allows it. Open **Review comments** to find discussions that aren't tied to a visible line.

### Ask about any lines in one click

Select code, then click **Explain**, **Why this way?**, **Change impact**, **Find bugs**, or **Trace an example**. You can also type your own question. Copilot gets the file, the line numbers, and the revision, and answers in your current chat.

### Jump to a definition and back

Click a function, method, class, or type name in the code to open its definition. The back arrow returns you to the line you left. The [guide](docs/guide.md#go-to-a-definition) lists which names can be followed.

### Follow calls on a visual graph

Open **Call graph** to see who calls the current file and what it calls. Click a function to jump to its code. The graph supports JavaScript, TypeScript, Python, C#, Go, Java, Bash, and PowerShell.

![The call graph for github.mjs, with callers on the left and callees on the right](assets/readme/graph-en.png)

### Look at the same code as Copilot

You and Copilot share the canvas. Copilot can read your selection, so you can ask "Is this the right place for this check?" in chat without pasting code. It can also open a file at the lines it is talking about.

### Read in English or Japanese

Switch the language from the top bar. The questions and Copilot's answers to them follow it.

## Install

Run these commands in a terminal:

```sh
copilot plugin marketplace add TsuyoshiUshio/deep-code-reader
copilot plugin install deep-code-reader@deep-code-reader
```

Start or reload a GitHub Copilot App session, then ask:

> Open Deep Code Reader

You can also name what you want to read:

> Open PR 12 in Deep Code Reader

GitHub pull requests need the [GitHub CLI](https://cli.github.com/), signed in to an account that can read the repository. Azure DevOps pull requests use your Git credentials.

## Learn more

The [guide](docs/guide.md) covers [PR and commit browsing](docs/guide.md#browse-a-pr-or-commit), [call graph limits](docs/guide.md#what-the-call-graph-can-tell-you), and [local development](docs/guide.md#develop-locally).

Deep Code Reader is available under the [MIT license](LICENSE).
