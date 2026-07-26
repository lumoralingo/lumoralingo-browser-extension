export function createTrustedOperationAuthority(options = {}) {
  const maxAgeMs = Number(options.maxAgeMs ?? 1000);
  const now = options.now ?? (() => performance.now());
  const issuedCapabilities = new WeakSet();
  const consumedCapabilities = new WeakSet();

  function issue(event, operation) {
    if (event?.isTrusted !== true) {
      return null;
    }
    const capability = Object.freeze({
      operation,
      expiresAt: now() + maxAgeMs
    });
    issuedCapabilities.add(capability);
    return capability;
  }

  function isValid(capability, operation) {
    return Boolean(
      capability &&
      issuedCapabilities.has(capability) &&
      !consumedCapabilities.has(capability) &&
      capability.operation === operation &&
      now() <= capability.expiresAt
    );
  }

  function consume(capability, operation) {
    if (!isValid(capability, operation)) {
      return false;
    }
    consumedCapabilities.add(capability);
    return true;
  }

  return Object.freeze({ consume, isValid, issue });
}
