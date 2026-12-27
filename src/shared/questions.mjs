/** One-click questions, in display order. The UI shows `label`; the agent receives `prompt`. */
export const QUESTIONS = [
  {
    id: "explain",
    label: { ja: "解説して", en: "Explain" },
    prompt: {
      ja: "このコードが何をしているのか解説してください。最初に一文で要約し、そのあと処理の流れを順に説明してください。",
      en: "Explain what this code does. Start with a one-sentence summary, then walk through the flow in order.",
    },
  },
  {
    id: "why",
    label: { ja: "なぜこう書くの？", en: "Why this way?" },
    prompt: {
      ja: "このコードはなぜこのように書かれているのでしょうか。周辺のコードや履歴を確認し、設計の意図と、確認できた根拠、推測の部分を分けて説明してください。",
      en: "Why is this code written this way? Check the surrounding code and history, and separate the design intent you can support with evidence from what you are inferring.",
    },
  },
  {
    id: "impact",
    label: { ja: "変更の影響は？", en: "Change impact" },
    prompt: {
      ja: "このコードを変更すると、どこに影響しますか。呼び出し元と依存箇所を実際に検索し、ファイルと行番号つきで挙げてください。",
      en: "What would be affected if this code changed? Search for the real callers and dependents and list them with file and line numbers.",
    },
  },
  {
    id: "bugs",
    label: { ja: "バグはある？", en: "Find bugs" },
    prompt: {
      ja: "このコードにバグや見落とされたエッジケースがないか調べてください。それぞれ、発生する具体的な入力や条件を示してください。問題がなければ、ないと答えてください。",
      en: "Look for bugs and missed edge cases in this code. For each one, give the concrete input or condition that triggers it. If there are none, say so.",
    },
  },
  {
    id: "example",
    label: { ja: "具体例で追う", en: "Trace an example" },
    prompt: {
      ja: "具体的な入力例をひとつ選び、このコードの中で値がどう変わっていくかを一行ずつ追って見せてください。",
      en: "Pick one concrete input and trace through this code line by line, showing how the values change.",
    },
  },
];
