/**
 * What is kept of an app error for feedback (SAB-143): never an amount. Some errors name the value they failed
 * on, so every digit is sent as 9. React's own error number stays: it is all a released app says about it.
 */
export function maskError(message: string): string {
  const head = /^(Uncaught )?(Error: )?Minified React error #\d+/.exec(message)?.[0] ?? "";
  return head + message.slice(head.length).replace(/\p{Nd}/gu, "9");
}

/** Only where in the code it happened: a browser's stack may start with the message again. */
export function framesOf(stack: string | undefined): string | undefined {
  const frames = stack?.split("\n").filter((l) => /^\s+at .*:\d+:\d+\)?$|^[^\s@]*@\S*:\d+:\d+$/.test(l));
  return frames?.length ? frames.join("\n") : undefined;
}
