export function createLookupSurface(options) {
  const {
    applyLookupActionDividerStyle,
    applyLookupTriggerIconStyle,
    applyLookupTriggerSheenStyle,
    preferredTargetRect
  } = options;
  const LIQUID_GLASS_FILTER_ID = "__owh_liquid_glass_filter__";
  const LIQUID_GLASS_POPUP_FILTER_ID = "__owh_liquid_glass_popup_filter__";
  const LIQUID_GLASS_SVG_ID = "__owh_liquid_glass_svg__";

  function lookupTriggerSignature(handle, rect, options = {}) {
    return [
      handle.token.interactionId,
      handle.matchKind ?? "word",
      handle.matchedText,
      options.showMarkKnown ? "mark-known" : "lookup-only",
      options.showMarkKnownLabel ? "expanded" : "compact",
      Math.round(rect.left ?? 0),
      Math.round(rect.top ?? 0),
      Math.round(rect.width ?? 0),
      Math.round(rect.height ?? 0)
    ].join("|");
  }

  function lookupTriggerIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "10.5");
    circle.setAttribute("cy", "10.5");
    circle.setAttribute("r", "5.5");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", "15");
    line.setAttribute("y1", "15");
    line.setAttribute("x2", "20");
    line.setAttribute("y2", "20");
    svg.append(circle, line);
    applyLookupTriggerIconStyle(svg);
    return svg;
  }

  function markKnownTriggerIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "8.5");
    const check = document.createElementNS("http://www.w3.org/2000/svg", "path");
    check.setAttribute("d", "m8 12.5 2.6 2.5 5.5-6");
    svg.append(circle, check);
    applyLookupTriggerIconStyle(svg);
    return svg;
  }

  function lookupTriggerSheen(tone) {
    const sheen = document.createElement("span");
    sheen.setAttribute("aria-hidden", "true");
    applyLookupTriggerSheenStyle(sheen, tone);
    return sheen;
  }

  function lookupActionDivider(tone) {
    const divider = document.createElement("span");
    divider.setAttribute("aria-hidden", "true");
    divider.setAttribute("data-owh-quick-action-divider", "");
    applyLookupActionDividerStyle(divider, tone);
    return divider;
  }

  function lookupSurfaceTone(handle, inputRect) {
    const rect = inputRect ?? preferredTargetRect(handle) ?? {};
    const x = Math.max(
      0,
      Math.min(window.innerWidth - 1, Number(rect.left ?? 0) + Number(rect.width ?? 0) / 2)
    );
    const y = Math.max(
      0,
      Math.min(window.innerHeight - 1, Number(rect.top ?? 0) + Number(rect.height ?? 0) / 2)
    );
    const pointTarget = document.elementFromPoint(x, y);
    let element = handle?.primaryElement?.parentElement ?? (pointTarget instanceof Element ? pointTarget : null);
    let red = 0;
    let green = 0;
    let blue = 0;
    let opacity = 0;

    while (element && opacity < 0.98) {
      const color = parseCssRgb(getComputedStyle(element).backgroundColor);
      if (color && color.alpha > 0) {
        const contribution = color.alpha * (1 - opacity);
        red += color.red * contribution;
        green += color.green * contribution;
        blue += color.blue * contribution;
        opacity += contribution;
      }
      const root = element.getRootNode();
      element = element.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }

    const rootColorScheme = getComputedStyle(document.documentElement).colorScheme.toLowerCase();
    const supportedSchemes = rootColorScheme.split(/\s+/);
    const supportsDark = supportedSchemes.includes("dark");
    const supportsLight = supportedSchemes.includes("light");
    const darkFallback = supportsDark && (
      !supportsLight || window.matchMedia("(prefers-color-scheme: dark)").matches
    );
    const fallback = darkFallback ? 18 : 255;
    red += fallback * (1 - opacity);
    green += fallback * (1 - opacity);
    blue += fallback * (1 - opacity);

    return relativeLuminance(red, green, blue) < 0.24 ? "dark" : "light";
  }

  function parseCssRgb(value) {
    const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
    if (channels.length < 3 || channels.some((channel) => !Number.isFinite(channel))) {
      return null;
    }
    return {
      red: channels[0],
      green: channels[1],
      blue: channels[2],
      alpha: Math.max(0, Math.min(1, channels[3] ?? 1))
    };
  }

  function relativeLuminance(red, green, blue) {
    const [r, g, b] = [red, green, blue].map((channel) => {
      const value = Math.max(0, Math.min(255, channel)) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function ensureLiquidGlassFilter(width) {
    const height = 36;
    const filterId = `${LIQUID_GLASS_FILTER_ID}_${width}`;
    if (document.getElementById(filterId)) {
      return filterId;
    }
    const mapUrl = liquidGlassDisplacementMap(width, height, {
      radius: height / 2,
      edgeDepth: 5,
      resolution: 2
    });
    if (!mapUrl) {
      return "";
    }
    installLiquidGlassFilter(filterId, width, height, mapUrl, [9.2, 8.6, 8]);
    return filterId;
  }

  function refreshPopupLiquidGlassFilter(popup) {
    const width = Math.round(popup.offsetWidth);
    const height = Math.round(popup.offsetHeight);
    if (width <= 0 || height <= 0) {
      return;
    }
    const signature = `${width}x${height}`;
    if (popup.dataset.owhGlassFilterSize === signature) {
      return;
    }
    const mapUrl = liquidGlassDisplacementMap(width, height, {
      radius: Math.min(20, width / 2, height / 2),
      edgeDepth: 8,
      resolution: 1
    });
    if (!mapUrl) {
      return;
    }
    installLiquidGlassFilter(LIQUID_GLASS_POPUP_FILTER_ID, width, height, mapUrl, [14, 13, 12]);
    popup.dataset.owhGlassFilterSize = signature;
    const backdropFilter = `blur(0.5px) url(#${LIQUID_GLASS_POPUP_FILTER_ID}) blur(5px) saturate(1.16) brightness(1.02)`;
    popup.style.setProperty("backdrop-filter", backdropFilter, "important");
    popup.style.setProperty("-webkit-backdrop-filter", backdropFilter, "important");
  }

  function installLiquidGlassFilter(filterId, width, height, mapUrl, scales) {
    document.getElementById(filterId)?.remove();
    const svg = ensureLiquidGlassSvg();
    const filter = liquidGlassSvgElement("filter", {
      id: filterId,
      x: 0,
      y: 0,
      width,
      height,
      filterUnits: "userSpaceOnUse",
      primitiveUnits: "userSpaceOnUse",
      "color-interpolation-filters": "sRGB"
    });
    const map = liquidGlassSvgElement("feImage", {
      href: mapUrl,
      x: 0,
      y: 0,
      width,
      height,
      preserveAspectRatio: "none",
      result: "owh-glass-map"
    });
    const channel = (name, scale, values) => {
      const displaced = liquidGlassSvgElement("feDisplacementMap", {
        in: "SourceGraphic",
        in2: "owh-glass-map",
        scale,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: `owh-glass-${name}-source`
      });
      const matrix = liquidGlassSvgElement("feColorMatrix", {
        in: `owh-glass-${name}-source`,
        type: "matrix",
        values,
        result: `owh-glass-${name}`
      });
      return [displaced, matrix];
    };
    const red = channel("red", scales[0], "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0");
    const green = channel("green", scales[1], "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0");
    const blue = channel("blue", scales[2], "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0");
    const redGreen = liquidGlassSvgElement("feBlend", {
      in: "owh-glass-red",
      in2: "owh-glass-green",
      mode: "screen",
      result: "owh-glass-red-green"
    });
    const output = liquidGlassSvgElement("feBlend", {
      in: "owh-glass-red-green",
      in2: "owh-glass-blue",
      mode: "screen"
    });

    filter.append(map, ...red, ...green, ...blue, redGreen, output);
    svg.querySelector("defs")?.append(filter);
  }

  function ensureLiquidGlassSvg() {
    let svg = document.getElementById(LIQUID_GLASS_SVG_ID);
    if (svg) {
      return svg;
    }
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.id = LIQUID_GLASS_SVG_ID;
    svg.setAttribute("width", "0");
    svg.setAttribute("height", "0");
    svg.setAttribute("aria-hidden", "true");
    svg.style.setProperty("position", "fixed", "important");
    svg.style.setProperty("width", "0", "important");
    svg.style.setProperty("height", "0", "important");
    svg.style.setProperty("overflow", "hidden", "important");
    svg.style.setProperty("pointer-events", "none", "important");
    svg.append(document.createElementNS("http://www.w3.org/2000/svg", "defs"));
    document.documentElement.append(svg);
    return svg;
  }

  function liquidGlassSvgElement(name, attributes = {}) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) {
      node.setAttribute(key, String(value));
    }
    return node;
  }

  function liquidGlassDisplacementMap(width, height, options = {}) {
    const resolution = options.resolution ?? 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * resolution;
    canvas.height = height * resolution;
    const context = canvas.getContext("2d");
    if (!context) {
      return "";
    }

    const pixels = context.createImageData(canvas.width, canvas.height);
    const radius = Math.max(1, Math.min(options.radius ?? height / 2, width / 2, height / 2));
    const edgeDepth = Math.max(1, Math.min(options.edgeDepth ?? 5, radius));
    const halfWidth = width / 2;
    const halfHeight = height / 2;
    for (let pixelY = 0; pixelY < canvas.height; pixelY += 1) {
      const y = (pixelY + 0.5) / resolution;
      for (let pixelX = 0; pixelX < canvas.width; pixelX += 1) {
        const x = (pixelX + 0.5) / resolution;
        const relativeX = x - halfWidth;
        const relativeY = y - halfHeight;
        const quadrantX = Math.abs(relativeX) - (halfWidth - radius);
        const quadrantY = Math.abs(relativeY) - (halfHeight - radius);
        const outsideX = Math.max(quadrantX, 0);
        const outsideY = Math.max(quadrantY, 0);
        const signedDistance = Math.hypot(outsideX, outsideY) + Math.min(Math.max(quadrantX, quadrantY), 0) - radius;
        const distanceFromEdge = -signedDistance;
        let normalX;
        let normalY;
        if (quadrantX > 0 && quadrantY > 0) {
          const length = Math.hypot(quadrantX, quadrantY) || 1;
          normalX = Math.sign(relativeX) * quadrantX / length;
          normalY = Math.sign(relativeY) * quadrantY / length;
        } else if (quadrantX > quadrantY) {
          normalX = Math.sign(relativeX) || 1;
          normalY = 0;
        } else {
          normalX = 0;
          normalY = Math.sign(relativeY) || 1;
        }

        const offset = (pixelY * canvas.width + pixelX) * 4;
        let red = 128;
        let green = 128;
        if (distanceFromEdge >= 0 && distanceFromEdge < edgeDepth) {
          const edgeFade = Math.min(1, distanceFromEdge / 0.75);
          const depthRatio = distanceFromEdge / edgeDepth;
          const refraction = edgeFade * (1 - depthRatio) ** 0.7;
          red += -normalX * refraction * 127;
          green += -normalY * refraction * 127;
        }
        pixels.data[offset] = Math.max(0, Math.min(255, Math.round(red)));
        pixels.data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
        pixels.data[offset + 2] = 128;
        pixels.data[offset + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png");
  }

  return Object.freeze({
    ensureLiquidGlassFilter,
    lookupActionDivider,
    lookupSurfaceTone,
    lookupTriggerIcon,
    lookupTriggerSheen,
    lookupTriggerSignature,
    markKnownTriggerIcon,
    refreshPopupLiquidGlassFilter
  });
}
