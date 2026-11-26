export const messageMenuSymbols = [
  "reply",
  "copy",
  "rate",
  "quote",
  "speak",
  "select",
  "unread",
] as const;

export type MessageMenuSymbol = (typeof messageMenuSymbols)[number];

export type MessageMenuEntry = {
  id: string;
  title: string;
  symbol?: MessageMenuSymbol;
  displayInline?: boolean;
  subactions?: MessageMenuEntry[];
};

export function buildMessageContextMenu({
  labels,
  include,
}: {
  labels: Record<MessageMenuSymbol, string>;
  include: {
    reply?: boolean;
    quote: boolean;
    rate: boolean;
    speak: boolean;
    select: boolean;
    unread?: boolean;
  };
}): MessageMenuEntry[] {
  const secondary: MessageMenuEntry[] = [
    ...(include.quote ? [entry("quote", labels.quote)] : []),
    ...(include.speak ? [entry("speak", labels.speak)] : []),
    ...(include.select ? [entry("select", labels.select)] : []),
  ];
  return [
    ...(include.reply !== false ? [entry("reply", labels.reply)] : []),
    ...(include.unread ? [entry("unread", labels.unread)] : []),
    entry("copy", labels.copy),
    ...(include.rate ? [entry("rate", labels.rate)] : []),
    ...(secondary.length > 0
      ? [
          {
            id: "secondary",
            title: "",
            displayInline: true,
            subactions: secondary,
          },
        ]
      : []),
  ];
}

function entry(symbol: MessageMenuSymbol, title: string): MessageMenuEntry {
  return { id: symbol, title, symbol };
}
