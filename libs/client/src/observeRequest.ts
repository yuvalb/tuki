export function requestMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : "The operation failed. Refresh and try again.";
}

/** Cleanup detaches this effect's handlers. The request itself may still finish. */
export function observeRequest<T>(
  request: Promise<T>,
  ready: (value: T) => void,
  failed: (reason: unknown) => void,
) {
  let current = true;
  void request
    .then((value) => {
      if (current) ready(value);
    })
    .catch((reason: unknown) => {
      if (current) failed(reason);
    });
  return () => {
    current = false;
  };
}
