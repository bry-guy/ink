import {Buffer} from 'node:buffer';
import test, {type TestContext} from 'node:test';
import React, {useState} from 'react';
import delay from 'delay';
import {
	render,
	Box,
	Text,
	useApp,
	useCursor,
	useInput,
	usePaste,
} from '../src/index.js';
import {createInputParser} from '../src/input-parser.js';
import {
	formatLocalEchoHint,
	isLocalEchoSequence,
	localEchoOff,
	localEchoQuery,
	parseLocalEchoReply,
} from '../src/local-echo-hints.js';
import {bsu, esu} from '../src/write-synchronized.js';
import {createStdin, emitReadable} from './helpers/create-stdin.js';
import createStdout from './helpers/create-stdout.js';
import {act} from './helpers/act.js';

const replyV1 = '\u{1B}]7600;v=1\u{1B}\\';
const replyV1Bel = '\u{1B}]7600;v=1\u{07}';

test('parseLocalEchoReply validates OSC 7600 replies and ignores unknown keys', (t: TestContext) => {
	t.assert.strictEqual(parseLocalEchoReply(replyV1), '1');
	t.assert.strictEqual(parseLocalEchoReply(replyV1Bel), '1');
	t.assert.strictEqual(
		parseLocalEchoReply('\u{1B}]7600;v=1:extra=foo_bar-2.0+/=\u{1B}\\'),
		'1',
	);
	t.assert.strictEqual(parseLocalEchoReply('\u{1B}]7600;v=2\u{1B}\\'), '2');
	t.assert.strictEqual(parseLocalEchoReply('\u{1B}]7600;?\u{1B}\\'), undefined);
	t.assert.strictEqual(parseLocalEchoReply('\u{1B}]7600;-\u{1B}\\'), undefined);
	t.assert.strictEqual(
		parseLocalEchoReply('\u{1B}]7600;v=abc\u{1B}\\'),
		undefined,
	);
	t.assert.strictEqual(
		parseLocalEchoReply('\u{1B}]7600;v=1:v=2\u{1B}\\'),
		undefined,
	);
	t.assert.strictEqual(
		parseLocalEchoReply('\u{1B}]7600;foo=bar\u{1B}\\'),
		undefined,
	);
	t.assert.strictEqual(
		parseLocalEchoReply(`\u{1B}]7600;v=1:x=${'a'.repeat(1025)}\u{1B}\\`),
		undefined,
	);
	t.assert.strictEqual(isLocalEchoSequence('\u{1B}]7600;v=abc\u{1B}\\'), true);
	t.assert.strictEqual(isLocalEchoSequence('\u{1B}]7600;v=1'), false);
});

test('formatLocalEchoHint encodes fields and rejects invalid values', (t: TestContext) => {
	t.assert.strictEqual(
		formatLocalEchoHint({room: 60}),
		'\u{1B}]7600;b=0:a=0:w=60\u{1B}\\',
	);
	t.assert.strictEqual(
		formatLocalEchoHint({before: 2, after: 3, room: 10}),
		'\u{1B}]7600;b=2:a=3:w=10\u{1B}\\',
	);
	t.assert.strictEqual(
		formatLocalEchoHint({
			before: 1,
			after: 2,
			room: 8,
			ops: 'ibdme',
			excluded: '()한',
			caret: 'r',
		}),
		`\u{1B}]7600;b=1:a=2:w=8:o=ibdme:x=${Buffer.from('()한', 'utf8').toString('base64')}:c=r\u{1B}\\`,
	);
	t.assert.strictEqual(
		formatLocalEchoHint({room: 10, ops: 'ibm', caret: 't'}),
		'\u{1B}]7600;b=0:a=0:w=10\u{1B}\\',
	);
	t.assert.strictEqual(formatLocalEchoHint({room: 10, ops: 'ir'}), undefined);
	t.assert.strictEqual(formatLocalEchoHint({room: 10, ops: ''}), undefined);
	t.assert.strictEqual(formatLocalEchoHint({room: -1}), undefined);
	t.assert.strictEqual(
		formatLocalEchoHint({room: 10, excluded: 'a'.repeat(800)}),
		undefined,
	);
});

test('input parser keeps an OSC 7600 reply as one event and preserves Alt+]', (t: TestContext) => {
	const parser = createInputParser();
	t.assert.deepStrictEqual(parser.push('\u{1B}]7600;v='), []);
	t.assert.strictEqual(parser.hasPendingEscape(), true);
	t.assert.deepStrictEqual(parser.push('1\u{1B}'), []);
	t.assert.deepStrictEqual(parser.push('\\한'), [replyV1, '한']);
	t.assert.deepStrictEqual(parser.push(replyV1Bel), [replyV1Bel]);
	t.assert.deepStrictEqual(parser.push('\u{1B}]a'), ['\u{1B}]', 'a']);
	t.assert.deepStrictEqual(parser.push('\u{1B}[200~hi\u{1B}[201~'), [
		{paste: 'hi'},
	]);
});

test('does not query or write hints when non-interactive, non-TTY, debug, or screen reader', async (t: TestContext) => {
	function Field() {
		const {setCursorPosition, setLocalEchoHint} = useCursor();
		useInput(() => {});
		setCursorPosition({x: 2, y: 0});
		setLocalEchoHint({room: 10});
		return <Text>{'> '}</Text>;
	}

	const cases = [
		{interactive: false, isTty: true, debug: false, screenReader: false},
		{interactive: true, isTty: false, debug: false, screenReader: false},
		{interactive: true, isTty: true, debug: true, screenReader: false},
		{interactive: true, isTty: true, debug: false, screenReader: true},
	];

	await Promise.all(
		cases.map(async options => {
			const stdout = createStdout(80, options.isTty);
			const stdin = createStdin();
			const app = render(<Field />, {
				stdin,
				stdout,
				interactive: options.interactive,
				debug: options.debug,
				isScreenReaderEnabled: options.screenReader,
			});
			emitReadable(stdin, replyV1);
			await delay(20);
			app.unmount();
			t.assert.strictEqual(stdout.getWrites().join('').includes('7600'), false);
		}),
	);
});

for (const isIncrementalRendering of [false, true]) {
	test(`local echo hint lifecycle (incremental: ${isIncrementalRendering})`, async (t: TestContext) => {
		const stdout = createStdout(20);
		const stdin = createStdin();
		const inputs: string[] = [];
		const pastes: string[] = [];
		let suspendTerminal!: ReturnType<typeof useApp>['suspendTerminal'];
		let updateIsFocused!: (isFocused: boolean) => void;

		function Field() {
			suspendTerminal = useApp().suspendTerminal;
			const [text, setText] = useState('');
			const [isFocused, setIsFocused] = useState(true);
			updateIsFocused = setIsFocused;
			const {setCursorPosition, setLocalEchoHint} = useCursor();

			useInput((input, key) => {
				inputs.push(input);
				if (key.backspace) {
					setText(previous => previous.slice(0, -1));
					return;
				}

				if (input !== '' && !key.ctrl && !key.meta) {
					setText(previous => previous + input);
				}
			});

			usePaste(value => {
				pastes.push(value);
				setText(previous => previous + value);
			});

			setCursorPosition(isFocused ? {x: 2 + text.length, y: 0} : undefined);
			setLocalEchoHint(
				isFocused
					? {before: text.length, after: 0, room: 18 - text.length}
					: undefined,
			);

			return (
				<Box>
					<Text>{`> ${text}`}</Text>
				</Box>
			);
		}

		const app = render(<Field />, {
			stdin,
			stdout,
			interactive: true,
			incrementalRendering: isIncrementalRendering,
		});
		t.after(() => {
			app.unmount();
		});

		const initialWrites = stdout.getWrites().join('');
		t.assert.ok(initialWrites.includes(localEchoQuery));
		t.assert.strictEqual(initialWrites.includes('\u{1B}]7600;b='), false);
		t.assert.strictEqual(initialWrites.includes(localEchoOff), false);

		// Typing before a reply writes no hints.
		let before = stdout.getWrites().length;
		emitReadable(stdin, 'a');
		await delay(50);
		t.assert.strictEqual(
			stdout.getWrites().slice(before).join('').includes('7600'),
			false,
		);

		// The reply is consumed before useInput and publishes the hint for the frame already drawn.
		before = stdout.getWrites().length;
		emitReadable(stdin, replyV1);
		t.assert.strictEqual(
			stdout.getWrites().slice(before).join(''),
			'\u{1B}]7600;b=1:a=0:w=17\u{1B}\\',
		);
		t.assert.deepStrictEqual(inputs, ['a']);

		// A pasted reply is paste text, not a reply, and the frame gets a new hint.
		before = stdout.getWrites().length;
		const pastedReply = `\u{1B}[200~${replyV1}\u{1B}[201~`;
		emitReadable(stdin, pastedReply);
		await delay(50);
		t.assert.deepStrictEqual(pastes, [replyV1]);
		const afterPaste = stdout.getWrites().slice(before).join('');
		t.assert.ok(
			afterPaste.includes(
				`\u{1B}]7600;b=${1 + replyV1.length}:a=0:w=${17 - replyV1.length}\u{1B}\\`,
			),
		);
		t.assert.ok(afterPaste.includes(bsu));
		t.assert.ok(afterPaste.includes(esu));

		// Terminal reports that draw nothing leave the hint alone.
		before = stdout.getWrites().length;
		emitReadable(stdin, '\u{1B}[I');
		await delay(20);
		t.assert.strictEqual(
			stdout.getWrites().slice(before).join('').includes('7600'),
			false,
		);

		// Typing moves the caret, and the new frame gets a new hint.
		before = stdout.getWrites().length;
		emitReadable(stdin, 'b');
		await delay(50);
		t.assert.ok(
			stdout
				.getWrites()
				.slice(before)
				.join('')
				.includes(
					`\u{1B}]7600;b=${2 + replyV1.length}:a=0:w=${16 - replyV1.length}\u{1B}\\`,
				),
		);

		// Blur turns hints off.
		before = stdout.getWrites().length;
		await act(async () => {
			updateIsFocused(false);
		});
		await delay(50);
		t.assert.ok(
			stdout.getWrites().slice(before).join('').includes(localEchoOff),
		);

		// Refocus re-emits the hint.
		before = stdout.getWrites().length;
		await act(async () => {
			updateIsFocused(true);
		});
		await delay(50);
		t.assert.ok(
			stdout
				.getWrites()
				.slice(before)
				.join('')
				.includes(
					`\u{1B}]7600;b=${2 + replyV1.length}:a=0:w=${16 - replyV1.length}\u{1B}\\`,
				),
		);

		// Suspend sends off; resume re-queries and sends no hint until a new reply arrives.
		before = stdout.getWrites().length;
		const suspension = await suspendTerminal();
		t.assert.ok(
			stdout.getWrites().slice(before).join('').includes(localEchoOff),
		);

		before = stdout.getWrites().length;
		await suspension.resume();
		const afterResume = stdout.getWrites().slice(before).join('');
		t.assert.ok(afterResume.includes(localEchoQuery));
		t.assert.strictEqual(afterResume.includes('\u{1B}]7600;b='), false);

		before = stdout.getWrites().length;
		emitReadable(stdin, replyV1);
		t.assert.strictEqual(
			stdout.getWrites().slice(before).join(''),
			`\u{1B}]7600;b=${2 + replyV1.length}:a=0:w=${16 - replyV1.length}\u{1B}\\`,
		);

		// Unmount sends off once.
		before = stdout.getWrites().length;
		app.unmount();
		const offCount =
			stdout.getWrites().slice(before).join('').split(localEchoOff).length - 1;
		t.assert.strictEqual(offCount, 1);
	});
}

test('exitOnCtrlC sends off before exiting', async (t: TestContext) => {
	const stdout = createStdout(40);
	const stdin = createStdin();

	function Field() {
		const {setCursorPosition, setLocalEchoHint} = useCursor();
		useInput(() => {});
		setCursorPosition({x: 2, y: 0});
		setLocalEchoHint({room: 38});
		return <Text>{'> '}</Text>;
	}

	const app = render(<Field />, {stdin, stdout, interactive: true});
	emitReadable(stdin, replyV1);

	const before = stdout.getWrites().length;
	emitReadable(stdin, '\u{03}');
	await app.waitUntilExit();
	const afterExit = stdout.getWrites().slice(before).join('');
	const offCount = afterExit.split(localEchoOff).length - 1;
	t.assert.strictEqual(offCount, 1);
});

test('swapping input hooks turns hints off and asks once', async (t: TestContext) => {
	const stdout = createStdout(40);
	const stdin = createStdin();
	let updateStep!: (step: number) => void;

	function InputA() {
		const {setCursorPosition, setLocalEchoHint} = useCursor();
		useInput(() => {});
		setCursorPosition({x: 2, y: 0});
		setLocalEchoHint({room: 38});
		return <Text>{'> '}</Text>;
	}

	function InputB() {
		const {setCursorPosition, setLocalEchoHint} = useCursor();
		useInput(() => {});
		setCursorPosition({x: 2, y: 0});
		setLocalEchoHint({room: 38});
		return <Text>{'> '}</Text>;
	}

	function Example() {
		const [step, setStep] = useState(0);
		updateStep = setStep;
		return step === 0 ? <InputA /> : <InputB />;
	}

	const app = render(<Example />, {stdin, stdout, interactive: true});
	t.after(() => {
		app.unmount();
	});
	emitReadable(stdin, replyV1);

	const before = stdout.getWrites().length;
	await act(async () => {
		updateStep(1);
	});
	const afterSwap = stdout.getWrites().slice(before).join('');
	t.assert.ok(afterSwap.includes(localEchoOff));
	t.assert.strictEqual(afterSwap.split(localEchoQuery).length - 1, 1);
});
