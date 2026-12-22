// Exercise the same Android object-message contract in both editor packages.
export function streamContextUpdates(create: (targetWindow: Window) => {
  streamContextItem(callback: (item: { uuid?: string }) => void): void;
  deinit(): void;
}): string[] {
  const target = new EventTarget();
  let messageId = "";
  const relay = create(Object.assign(target, {
    parent: { postMessage(message: { messageId: string }) { messageId = message.messageId; } },
  }) as unknown as Window);
  const received: string[] = [];
  const send = (data: object) => target.dispatchEvent(new MessageEvent("message", { data }));
  relay.streamContextItem(item => { received.push(item.uuid ?? ""); });
  send({ action: "component-registered", sessionKey: "test" });
  const reply = (uuid: string) => send({ action: "reply", original: { messageId }, data: { item: { uuid } } });
  reply("a");
  reply("b");
  relay.deinit();
  reply("ignored");
  return received;
}
