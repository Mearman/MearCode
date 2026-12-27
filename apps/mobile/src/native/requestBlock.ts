interface NativeRequestBlock {
  readRequestBlock(address: string, localNetwork: boolean): Promise<string | null>;
}

/** What on this device stopped a request to `address`, as the system names it. */
// Imported lazily: loading `expo` at module scope breaks Node tests that import the connection.
export const readNativeRequestBlock = async (address: string, localNetwork: boolean) =>
  (await import("expo"))
    .requireNativeModule<NativeRequestBlock>("T3NativeControls")
    .readRequestBlock(address, localNetwork);
