import {Buffer} from 'node:buffer';

const osc7600Prefix = '\u{1B}]7600;';
const stringTerminator = '\u{1B}\\';
const bellTerminator = '\u{07}';
const maxBodyBytes = 1024;
const maxNumberDigits = 18;
const keyValuePattern = /^(?<key>[a-z]+)=(?<value>[\w+\-./=]+)$/;
const decimalPattern = new RegExp(String.raw`^\d{1,${maxNumberDigits}}$`);
const validOpsPattern = /^[bdeimr]+$/;

export const localEchoQuery = `${osc7600Prefix}?${stringTerminator}`;
export const localEchoOff = `${osc7600Prefix}-${stringTerminator}`;

/**
Hint describing how the terminal may locally echo typed keys at the active cursor position (OSC 7600).

@see https://github.com/bry-guy/ghossh/blob/main/spec/local-echo-hints.md
*/
export type LocalEchoHint = {
	/**
	Text cells before the caret, on the caret's row, that ops may move over or erase.

	@default 0
	*/
	readonly before?: number;

	/**
	Text cells from the caret to the end of the text on the caret's row.

	@default 0
	*/
	readonly after?: number;

	/**
	Cells from the caret to the end of the field on the caret's row, counting the caret's cell.
	*/
	readonly room: number;

	/**
	Allowed edit operations: `i` insert, `b` backspace, `d` delete, `m` left/right, `e` home/end, `r` overwrite.

	@default 'ibm'
	*/
	readonly ops?: string;

	/**
	Characters that are not plain inserts in this field and must stop prediction.
	*/
	readonly excluded?: string;

	/**
	How the caret is drawn: `'t'` for the terminal cursor, `'r'` for a reverse-video cell drawn by the app.

	@default 't'
	*/
	readonly caret?: 't' | 'r';
};

const isValidCellCount = (value: number): boolean =>
	Number.isSafeInteger(value) &&
	value >= 0 &&
	String(value).length <= maxNumberDigits;

const extractBody = (sequence: string): string | undefined => {
	if (!sequence.startsWith(osc7600Prefix)) {
		return undefined;
	}

	if (sequence.endsWith(stringTerminator)) {
		return sequence.slice(osc7600Prefix.length, -stringTerminator.length);
	}

	return sequence.endsWith(bellTerminator)
		? sequence.slice(osc7600Prefix.length, -bellTerminator.length)
		: undefined;
};

/**
Whether `sequence` is a complete OSC 7600 sequence ending in ST or BEL.
*/
export const isLocalEchoSequence = (sequence: string): boolean =>
	extractBody(sequence) !== undefined;

/**
Parse the protocol version from a terminal's OSC 7600 reply. Returns `undefined` for malformed or non-reply sequences.
*/
export const parseLocalEchoReply = (sequence: string): string | undefined => {
	const body = extractBody(sequence);
	if (
		body === undefined ||
		body === '' ||
		Buffer.byteLength(body, 'utf8') > maxBodyBytes
	) {
		return undefined;
	}

	let version: string | undefined;
	for (const part of body.split(':')) {
		const match = keyValuePattern.exec(part);
		if (!match) {
			return undefined;
		}

		const {key, value} = match.groups!;
		if (key !== 'v') {
			continue;
		}

		if (
			!decimalPattern.test(value!) ||
			(version !== undefined && version !== value)
		) {
			return undefined;
		}

		version = value;
	}

	return version;
};

/**
Format a hint as an OSC 7600 sequence without `n`. Returns `undefined` if any field is invalid or the encoded body exceeds the protocol limit.
*/
export const formatLocalEchoHint = (
	hint: LocalEchoHint,
): string | undefined => {
	const before = hint.before ?? 0;
	const after = hint.after ?? 0;
	const {room} = hint;
	const ops = hint.ops ?? 'ibm';
	const caret = hint.caret ?? 't';

	if (
		!isValidCellCount(before) ||
		!isValidCellCount(after) ||
		!isValidCellCount(room) ||
		!validOpsPattern.test(ops) ||
		(ops.includes('i') && ops.includes('r')) ||
		(caret !== 't' && caret !== 'r')
	) {
		return undefined;
	}

	const parts = [`b=${before}`, `a=${after}`, `w=${room}`];

	if (ops !== 'ibm') {
		parts.push(`o=${ops}`);
	}

	if (hint.excluded !== undefined && hint.excluded.length > 0) {
		parts.push(`x=${Buffer.from(hint.excluded, 'utf8').toString('base64')}`);
	}

	if (caret === 'r') {
		parts.push('c=r');
	}

	const body = parts.join(':');
	return body.length > maxBodyBytes
		? undefined
		: `${osc7600Prefix}${body}${stringTerminator}`;
};
