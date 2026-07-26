function validSpan(span) {
  return Boolean(
    span &&
    typeof span.rawText === "string" &&
    Number.isSafeInteger(span.start) &&
    Number.isSafeInteger(span.end) &&
    span.start >= 0 &&
    span.end > span.start &&
    span.end <= span.rawText.length
  );
}

function lineForSpan(span) {
  if (!validSpan(span) || span.rawText.slice(span.start, span.end).includes("\n")) {
    return null;
  }
  const lines = span.rawText.split("\n");
  let lineStart = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineEnd = lineStart + line.length;
    if (span.start >= lineStart && span.end <= lineEnd) {
      return {
        index,
        count: lines.length,
        text: line,
        start: span.start - lineStart,
        end: span.end - lineStart
      };
    }
    lineStart = lineEnd + 1;
  }
  return null;
}

function longestSuffixPrefixOverlap(previous, current) {
  const maximum = Math.min(previous.length, current.length);
  for (let length = maximum; length > 0; length -= 1) {
    if (previous.slice(previous.length - length) === current.slice(0, length)) {
      return length;
    }
  }
  return 0;
}

export function captionSpanContinuationKind(previous, current) {
  if (!validSpan(previous) || !validSpan(current)) {
    return null;
  }
  const previousText = previous.rawText.slice(previous.start, previous.end);
  const currentText = current.rawText.slice(current.start, current.end);
  if (previousText !== currentText) {
    return null;
  }
  if (
    previous.rawText === current.rawText &&
    previous.start === current.start &&
    previous.end === current.end
  ) {
    return "same-unit";
  }
  if (
    current.rawText.startsWith(previous.rawText) &&
    previous.start === current.start &&
    previous.end === current.end
  ) {
    return "unit-appended";
  }
  if (
    previous.rawText.startsWith(current.rawText) &&
    previous.start === current.start &&
    previous.end === current.end
  ) {
    return "unit-truncated";
  }

  const previousLine = lineForSpan(previous);
  const currentLine = lineForSpan(current);
  if (
    previousLine &&
    currentLine &&
    previousLine.start === currentLine.start &&
    previousLine.end === currentLine.end
  ) {
    const lineRetained = previousLine.text === currentLine.text ||
      currentLine.text.startsWith(previousLine.text) ||
      previousLine.text.startsWith(currentLine.text);
    if (lineRetained && previousLine.index === currentLine.index) {
      return "same-line";
    }
    if (
      lineRetained &&
      previousLine.count > 1 &&
      previousLine.index === previousLine.count - 1 &&
      currentLine.index === 0
    ) {
      return "line-rollup";
    }
  }

  const overlap = longestSuffixPrefixOverlap(previous.rawText, current.rawText);
  const mappedStart = previous.start - (previous.rawText.length - overlap);
  const minimumSafeOverlap = Math.max(previousText.length + 8, 12);
  if (
    overlap >= minimumSafeOverlap &&
    previous.start >= previous.rawText.length - overlap &&
    mappedStart === current.start &&
    mappedStart + previousText.length === current.end
  ) {
    return "unit-rollup";
  }
  return null;
}
