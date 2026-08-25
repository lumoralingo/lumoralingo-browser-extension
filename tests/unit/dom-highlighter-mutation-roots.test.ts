import { describe, expect, test } from "vitest";
// @ts-expect-error Extension content helpers are shipped as browser-native JS modules.
import { compactMutationScanRoots } from "../../apps/extension/src/content/highlighting/dom-highlighter.js";

class FakeScanNode {
  parentNode: FakeScanNode | null = null;
  host: FakeScanNode | null = null;
  isConnected = true;

  append(child: FakeScanNode): FakeScanNode {
    child.parentNode = this;
    return child;
  }
}

describe("DOM highlighter mutation root compaction", () => {
  test("keeps only outermost connected roots", () => {
    const documentRoot = new FakeScanNode();
    const parent = documentRoot.append(new FakeScanNode());
    const child = parent.append(new FakeScanNode());
    const grandchild = child.append(new FakeScanNode());
    const sibling = documentRoot.append(new FakeScanNode());
    const detached = new FakeScanNode();
    detached.isConnected = false;

    expect(compactMutationScanRoots([
      grandchild,
      child,
      sibling,
      parent,
      child,
      detached
    ])).toEqual([parent, sibling]);
  });

  test("treats an open shadow root as part of its host scan tree", () => {
    const documentRoot = new FakeScanNode();
    const host = documentRoot.append(new FakeScanNode());
    const shadowRoot = new FakeScanNode();
    shadowRoot.host = host;
    const shadowChild = shadowRoot.append(new FakeScanNode());

    expect(compactMutationScanRoots([shadowChild, shadowRoot, host])).toEqual([host]);
    expect(compactMutationScanRoots([shadowChild, shadowRoot])).toEqual([shadowRoot]);
  });
});
