/**
 * SGR Mouse Protocol Parser
 *
 * Parses ANSI SGR mouse sequences (\x1b[<btn;x;y;M/m format)
 * Used for terminal mouse event handling
 */

export interface MouseEvent {
  button: number; // 0=left, 1=middle, 2=right, 64=wheelUp, 65=wheelDown
  x: number; // 1-based column
  y: number; // 1-based row
  type: "press" | "release" | "move" | "wheel";
  modifiers: {
    shift: boolean;
    alt: boolean;
    ctrl: boolean;
  };
}

/**
 * Check if a buffer or string contains an SGR mouse sequence
 * SGR sequences start with \x1b[< (ESC [ <)
 */
export function isMouseSequence(data: Buffer | string): boolean {
  if (typeof data === "string") {
    return (
      data.length >= 3 &&
      data.charCodeAt(0) === 0x1b &&
      data.charCodeAt(1) === 0x5b &&
      data.charCodeAt(2) === 0x3c
    );
  }

  return (
    data.length >= 3 &&
    data[0] === 0x1b && // ESC
    data[1] === 0x5b && // [
    data[2] === 0x3c // <
  );
}

/**
 * Parse an SGR mouse sequence into a MouseEvent
 * Format: \x1b[<btn;x;y;M (press) or \x1b[<btn;x;y;m (release)
 *
 * Button encoding:
 * - Bits 0-1: button (0=left, 1=middle, 2=right)
 * - Bit 2 (4): shift modifier
 * - Bit 3 (8): alt modifier
 * - Bit 4 (16): ctrl modifier
 * - Bit 6 (64): wheel event (64=up, 65=down)
 */
export function parseMouseEvent(data: Buffer | string): MouseEvent | null {
  const str = typeof data === "string" ? data : data.toString();
  // eslint-disable-next-line no-control-regex -- mouse events start with ESC
  const regex = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/;
  const match = str.match(regex);

  if (!match || !match[1] || !match[2] || !match[3] || !match[4]) {
    return null;
  }

  const button = parseInt(match[1], 10);
  const x = parseInt(match[2], 10);
  const y = parseInt(match[3], 10);
  const eventType = match[4] === "M" ? "press" : "release";

  // Decode modifiers from button bits
  const modifiers = {
    shift: (button & 4) !== 0,
    alt: (button & 8) !== 0,
    ctrl: (button & 16) !== 0,
  };

  // Check if wheel event (bit 6 set)
  if (button & 64) {
    return {
      button,
      x,
      y,
      type: "wheel",
      modifiers,
    };
  }

  // Check if motion event (bit 5 set) — sent by \x1b[?1003h "any event" tracking
  if (button & 32) {
    const baseButton = button & 3;
    return {
      button: baseButton,
      x,
      y,
      type: "move",
      modifiers,
    };
  }

  // Regular button event (mask out modifier bits to get base button)
  const baseButton = button & 3;

  return {
    button: baseButton,
    x,
    y,
    type: eventType,
    modifiers,
  };
}
