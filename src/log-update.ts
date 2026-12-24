import ansiEscapes from 'ansi-escapes';
import cliCursor from 'cli-cursor';
import lineUpdate from './line-update.js';
import type {OutputStream} from './stream.js';
import {
	type CursorPosition,
	cursorPositionChanged,
	buildCursorSuffix,
	buildCursorOnlySequence,
	buildReturnToBottomPrefix,
	buildReturnToBottom,
	buildEraseFrame,
	hideCursorEscape,
} from './cursor-helpers.js';
import {
	type LocalEchoHint,
	formatLocalEchoHint,
	localEchoOff,
} from './local-echo-hints.js';

export type {CursorPosition} from './cursor-helpers.js';

export type LogUpdate = {
	clear: () => void;
	done: () => void;
	reset: () => void;
	sync: (text: string) => void;
	setCursorPosition: (position: CursorPosition | undefined) => void;
	isCursorDirty: () => boolean;
	setLocalEchoHint: (hint: LocalEchoHint | undefined) => void;
	flushLocalEchoHint: () => void;
	willRender: (text: string) => boolean;
	// Where the last render or sync left the real cursor, relative to the top of that frame. Undefined when no cursor position was active or after clear, reset or done.
	getCursorPosition: () => CursorPosition | undefined;
	(text: string): boolean;
};

// Tracks the hint the terminal has live, so a frame ends with a hint only when it changed, and a live hint is turned off with `-`.
const createLocalEchoState = (stream: OutputStream) => {
	let hint: LocalEchoHint | undefined;
	// The sequence the terminal has live, or undefined when no hint is live.
	let liveSequence: string | undefined;

	const getNextSequence = (
		activeCursor: CursorPosition | undefined,
	): string | undefined =>
		activeCursor && hint ? formatLocalEchoHint(hint) : undefined;

	const isDirty = (activeCursor: CursorPosition | undefined): boolean =>
		getNextSequence(activeCursor) !== liveSequence;

	const update = (activeCursor: CursorPosition | undefined): string => {
		const nextSequence = getNextSequence(activeCursor);
		const output =
			nextSequence ?? (liveSequence === undefined ? '' : localEchoOff);
		liveSequence = nextSequence;
		return output;
	};

	const flush = (activeCursor: CursorPosition | undefined): void => {
		if (isDirty(activeCursor)) {
			stream.write(update(activeCursor));
		}
	};

	return {
		set(nextHint: LocalEchoHint | undefined): void {
			hint = nextHint;
		},
		isDirty,
		update,
		flush,
		clear(): void {
			flush(undefined);
		},
		reset(): void {
			liveSequence = undefined;
		},
	};
};

// Count visible lines in a string, ignoring the trailing empty element
// that `split('\n')` produces when the string ends with '\n'.
const visibleLineCount = (lines: string[], text: string): number =>
	text.endsWith('\n') ? lines.length - 1 : lines.length;

// Non-TTY streams have no rows (and some report 0), so the cursor is never clamped there.
const getViewportRows = ({rows}: OutputStream): number =>
	rows !== undefined && rows > 0 ? rows : Infinity;

const createStandard = (
	stream: OutputStream,
	{showCursor = false} = {},
): LogUpdate => {
	const localEcho = createLocalEchoState(stream);
	let previousLineCount = 0;
	let previousOutput = '';
	let hasHiddenCursor = false;
	let cursorPosition: CursorPosition | undefined;
	let isCursorDirty = false;
	let previousCursorPosition: CursorPosition | undefined;
	// The rows the cursor was last placed in, which `clear` finds its row in after the terminal resizes.
	let previousViewportRows = Infinity;
	let wasCursorShown = false;

	const getActiveCursor = () => (isCursorDirty ? cursorPosition : undefined);
	const hasChanges = (
		text: string,
		activeCursor: CursorPosition | undefined,
	): boolean => {
		const hasCursorChanged = cursorPositionChanged(
			activeCursor,
			previousCursorPosition,
		);
		return text !== previousOutput || hasCursorChanged;
	};

	const render = (text: string) => {
		if (!showCursor && !hasHiddenCursor) {
			cliCursor.hide(stream);
			hasHiddenCursor = true;
		}

		// Only use cursor if setCursorPosition was called since last render.
		// This ensures stale positions don't persist after component unmount.
		const activeCursor = getActiveCursor();
		isCursorDirty = false;
		const hasCursorChanged = cursorPositionChanged(
			activeCursor,
			previousCursorPosition,
		);

		if (!hasChanges(text, activeCursor) && !localEcho.isDirty(activeCursor)) {
			return false;
		}

		if (text === previousOutput && !hasCursorChanged) {
			localEcho.flush(activeCursor);
			return true;
		}

		const lines = text.split('\n');
		const cursorSuffix = buildCursorSuffix(
			lines.length - 1,
			activeCursor,
			getViewportRows(stream),
		);
		const localEchoSuffix = localEcho.update(activeCursor);

		if (text === previousOutput && hasCursorChanged) {
			stream.write(
				buildCursorOnlySequence({
					cursorWasShown: wasCursorShown,
					previousLineCount,
					previousCursorPosition,
					cursorPosition: activeCursor,
					viewportRows: getViewportRows(stream),
				}) + localEchoSuffix,
			);
		} else {
			previousOutput = text;
			const returnPrefix = buildReturnToBottomPrefix(
				wasCursorShown,
				previousLineCount,
				previousCursorPosition,
			);
			// Rows above the viewport are in scrollback and can't be erased.
			const eraseCount = Math.min(previousLineCount, getViewportRows(stream));
			stream.write(
				returnPrefix +
					ansiEscapes.eraseLines(eraseCount) +
					text +
					cursorSuffix +
					localEchoSuffix,
			);
			previousLineCount = lines.length;
		}

		previousCursorPosition = activeCursor ? {...activeCursor} : undefined;
		previousViewportRows = getViewportRows(stream);
		wasCursorShown = activeCursor !== undefined;
		return true;
	};

	render.clear = () => {
		localEcho.clear();
		stream.write(
			buildEraseFrame(
				previousLineCount,
				previousCursorPosition,
				previousViewportRows,
				getViewportRows(stream),
			),
		);
		previousOutput = '';
		previousLineCount = 0;
		previousCursorPosition = undefined;
		wasCursorShown = false;
	};

	render.done = () => {
		localEcho.clear();
		if (previousCursorPosition) {
			// Leave the terminal at the output bottom before discarding the cursor position.
			stream.write(
				buildReturnToBottom(previousLineCount, previousCursorPosition),
			);
		}

		previousOutput = '';
		previousLineCount = 0;
		previousCursorPosition = undefined;
		wasCursorShown = false;

		if (showCursor) {
			return;
		}

		cliCursor.show(stream);
		hasHiddenCursor = false;
	};

	render.reset = () => {
		localEcho.reset();
		previousOutput = '';
		previousLineCount = 0;
		previousCursorPosition = undefined;
		wasCursorShown = false;
	};

	render.sync = (text: string) => {
		const activeCursor = isCursorDirty ? cursorPosition : undefined;
		isCursorDirty = false;

		const lines = text.split('\n');
		previousOutput = text;
		previousLineCount = lines.length;

		if (!activeCursor) {
			localEcho.clear();
			if (wasCursorShown) {
				stream.write(hideCursorEscape);
			}
		}

		if (activeCursor) {
			stream.write(
				buildCursorSuffix(
					lines.length - 1,
					activeCursor,
					getViewportRows(stream),
				) + localEcho.update(activeCursor),
			);
		}

		previousCursorPosition = activeCursor ? {...activeCursor} : undefined;
		previousViewportRows = getViewportRows(stream);
		wasCursorShown = activeCursor !== undefined;
	};

	render.setCursorPosition = (position: CursorPosition | undefined) => {
		cursorPosition = position;
		isCursorDirty = true;
	};

	render.isCursorDirty = () => isCursorDirty;
	render.setLocalEchoHint = localEcho.set;
	render.flushLocalEchoHint = () => {
		localEcho.flush(previousCursorPosition);
	};

	render.willRender = (text: string) => {
		const activeCursor = getActiveCursor();
		return hasChanges(text, activeCursor) || localEcho.isDirty(activeCursor);
	};

	render.getCursorPosition = () => previousCursorPosition;

	return render;
};

const createIncremental = (
	stream: OutputStream,
	{showCursor = false} = {},
): LogUpdate => {
	const localEcho = createLocalEchoState(stream);
	let previousLines: string[] = [];
	let previousOutput = '';
	let previousColumns = stream.columns;
	let hasHiddenCursor = false;
	let cursorPosition: CursorPosition | undefined;
	let isCursorDirty = false;
	let previousCursorPosition: CursorPosition | undefined;
	// The rows the cursor was last placed in, which `clear` finds its row in after the terminal resizes.
	let previousViewportRows = Infinity;
	let wasCursorShown = false;

	const getActiveCursor = () => (isCursorDirty ? cursorPosition : undefined);
	const hasChanges = (
		text: string,
		activeCursor: CursorPosition | undefined,
	): boolean => {
		const hasCursorChanged = cursorPositionChanged(
			activeCursor,
			previousCursorPosition,
		);
		return text !== previousOutput || hasCursorChanged;
	};

	const render = (text: string) => {
		if (!showCursor && !hasHiddenCursor) {
			cliCursor.hide(stream);
			hasHiddenCursor = true;
		}

		// Only use cursor if setCursorPosition was called since last render.
		// This ensures stale positions don't persist after component unmount.
		const activeCursor = getActiveCursor();
		isCursorDirty = false;
		const hasCursorChanged = cursorPositionChanged(
			activeCursor,
			previousCursorPosition,
		);

		if (!hasChanges(text, activeCursor) && !localEcho.isDirty(activeCursor)) {
			return false;
		}

		if (text === previousOutput && !hasCursorChanged) {
			localEcho.flush(activeCursor);
			return true;
		}

		const areColumnsUnchanged = previousColumns === stream.columns;
		previousColumns = stream.columns;
		const nextLines = text.split('\n');
		const visibleCount = visibleLineCount(nextLines, text);
		const previousVisible = visibleLineCount(previousLines, previousOutput);
		const localEchoSuffix = localEcho.update(activeCursor);

		if (text === previousOutput && hasCursorChanged) {
			stream.write(
				buildCursorOnlySequence({
					cursorWasShown: wasCursorShown,
					previousLineCount: previousLines.length,
					previousCursorPosition,
					cursorPosition: activeCursor,
					viewportRows: getViewportRows(stream),
				}) + localEchoSuffix,
			);
			previousCursorPosition = activeCursor ? {...activeCursor} : undefined;
			previousViewportRows = getViewportRows(stream);
			wasCursorShown = activeCursor !== undefined;
			return true;
		}

		const returnPrefix = buildReturnToBottomPrefix(
			wasCursorShown,
			previousLines.length,
			previousCursorPosition,
		);

		const viewportRows = getViewportRows(stream);
		// Diffing walks up `previousLines.length - 1` rows to the top of the previous frame. When that is past the top of the viewport, those rows are in scrollback, so erase what is visible and write the whole frame instead.
		const isPreviousFrameAboveViewport = previousLines.length > viewportRows;

		if (
			isPreviousFrameAboveViewport ||
			text === '\n' ||
			previousOutput.length === 0
		) {
			const cursorSuffix = buildCursorSuffix(
				nextLines.length - 1,
				activeCursor,
				viewportRows,
			);
			const eraseCount = Math.min(previousLines.length, viewportRows);
			stream.write(
				returnPrefix +
					ansiEscapes.eraseLines(eraseCount) +
					text +
					cursorSuffix +
					localEchoSuffix,
			);
			wasCursorShown = activeCursor !== undefined;
			previousCursorPosition = activeCursor ? {...activeCursor} : undefined;
			previousViewportRows = getViewportRows(stream);
			previousOutput = text;
			previousLines = nextLines;
			return true;
		}

		const hasTrailingNewline = text.endsWith('\n');

		// We aggregate all chunks for incremental rendering into a buffer, and then write them to stdout at the end.
		const buffer: string[] = [];

		buffer.push(returnPrefix);

		// Clear extra lines if the current content's line count is lower than the previous.
		if (visibleCount < previousVisible) {
			const didPreviousHaveTrailingNewline = previousOutput.endsWith('\n');
			const extraSlot = didPreviousHaveTrailingNewline ? 1 : 0;
			buffer.push(
				ansiEscapes.eraseLines(previousVisible - visibleCount + extraSlot),
				ansiEscapes.cursorUp(visibleCount),
			);
		} else if (previousLines.length > 1) {
			buffer.push(ansiEscapes.cursorUp(previousLines.length - 1));
		}

		for (let i = 0; i < visibleCount; i++) {
			const isLastLine = i === visibleCount - 1;

			// We do not write lines if the contents are the same. This prevents flickering during renders.
			// New blank rows need a line feed to scroll at the terminal bottom; the trailing split entry is not a visible row.
			if (i < previousVisible && nextLines[i] === previousLines[i]) {
				// Don't move past the last line when there's no trailing newline,
				// otherwise the cursor overshoots the rendered block.
				if (!isLastLine || hasTrailingNewline) {
					// `cursorNextLine` stops at the terminal bottom instead of scrolling, so the step off the row the previous frame ended on, which can be the terminal's last row, is a line feed.
					buffer.push(
						i < previousLines.length - 1 ? ansiEscapes.cursorNextLine : '\n',
					);
				}

				continue;
			}

			const nextLine = nextLines[i]!;
			const changedLine =
				areColumnsUnchanged && nextLines.length === previousLines.length
					? lineUpdate(previousLines[i]!, nextLine, stream.columns)
					: ansiEscapes.cursorTo(0) + ansiEscapes.eraseEndLine + nextLine;

			buffer.push(
				changedLine +
					// Don't append newline after the last line when the input
					// has no trailing newline (fullscreen mode).
					(isLastLine && !hasTrailingNewline ? '' : '\n'),
			);
		}

		const cursorSuffix = buildCursorSuffix(
			nextLines.length - 1,
			activeCursor,
			getViewportRows(stream),
		);
		buffer.push(cursorSuffix + localEchoSuffix);

		stream.write(buffer.join(''));

		wasCursorShown = activeCursor !== undefined;
		previousCursorPosition = activeCursor ? {...activeCursor} : undefined;
		previousViewportRows = getViewportRows(stream);
		previousOutput = text;
		previousLines = nextLines;
		return true;
	};

	render.clear = () => {
		localEcho.clear();
		stream.write(
			buildEraseFrame(
				previousLines.length,
				previousCursorPosition,
				previousViewportRows,
				getViewportRows(stream),
			),
		);
		previousOutput = '';
		previousLines = [];
		previousCursorPosition = undefined;
		wasCursorShown = false;
	};

	render.done = () => {
		localEcho.clear();
		if (previousCursorPosition) {
			// Leave the terminal at the output bottom before discarding the cursor position.
			stream.write(
				buildReturnToBottom(previousLines.length, previousCursorPosition),
			);
		}

		previousOutput = '';
		previousLines = [];
		previousCursorPosition = undefined;
		wasCursorShown = false;

		if (showCursor) {
			return;
		}

		cliCursor.show(stream);
		hasHiddenCursor = false;
	};

	render.reset = () => {
		localEcho.reset();
		previousOutput = '';
		previousLines = [];
		previousCursorPosition = undefined;
		wasCursorShown = false;
	};

	render.sync = (text: string) => {
		const activeCursor = isCursorDirty ? cursorPosition : undefined;
		isCursorDirty = false;

		previousColumns = stream.columns;
		const lines = text.split('\n');
		previousOutput = text;
		previousLines = lines;

		if (!activeCursor) {
			localEcho.clear();
			if (wasCursorShown) {
				stream.write(hideCursorEscape);
			}
		}

		if (activeCursor) {
			stream.write(
				buildCursorSuffix(
					lines.length - 1,
					activeCursor,
					getViewportRows(stream),
				) + localEcho.update(activeCursor),
			);
		}

		previousCursorPosition = activeCursor ? {...activeCursor} : undefined;
		previousViewportRows = getViewportRows(stream);
		wasCursorShown = activeCursor !== undefined;
	};

	render.setCursorPosition = (position: CursorPosition | undefined) => {
		cursorPosition = position;
		isCursorDirty = true;
	};

	render.isCursorDirty = () => isCursorDirty;
	render.setLocalEchoHint = localEcho.set;
	render.flushLocalEchoHint = () => {
		localEcho.flush(previousCursorPosition);
	};

	render.willRender = (text: string) => {
		const activeCursor = getActiveCursor();
		return hasChanges(text, activeCursor) || localEcho.isDirty(activeCursor);
	};

	render.getCursorPosition = () => previousCursorPosition;

	return render;
};

const create = (
	stream: OutputStream,
	{showCursor = false, incremental = false} = {},
): LogUpdate =>
	incremental
		? createIncremental(stream, {showCursor})
		: createStandard(stream, {showCursor});

const logUpdate = {create};
export default logUpdate;
