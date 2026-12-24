import {use, useRef, useCallback, useInsertionEffect} from 'react';
import CursorContext from '../components/CursorContext.js';
import {type CursorPosition} from '../log-update.js';
import {type LocalEchoHint} from '../local-echo-hints.js';

/**
A React hook that returns methods to control the terminal cursor position.

Setting a cursor position makes the cursor visible at the specified coordinates (relative to the Ink output origin). This is useful for IME (Input Method Editor) support, where the composing character is displayed at the cursor location.

Pass `undefined` to hide the cursor.

`setLocalEchoHint` optionally declares an OSC 7600 hint describing how the terminal may locally echo typed keys at that cursor position. Pass `undefined` to turn hints off.

@see https://github.com/bry-guy/ghossh/blob/main/spec/local-echo-hints.md
*/
const useCursor = () => {
	const context = use(CursorContext);
	const positionRef = useRef<CursorPosition | undefined>(undefined);
	const localEchoHintRef = useRef<LocalEchoHint | undefined>(undefined);

	const setCursorPosition = useCallback(
		(position: CursorPosition | undefined) => {
			positionRef.current = position;
		},
		[],
	);

	const setLocalEchoHint = useCallback((hint: LocalEchoHint | undefined) => {
		localEchoHintRef.current = hint;
	}, []);

	// Propagate cursor position to log-update only during commit phase.
	// useInsertionEffect runs before resetAfterCommit (which triggers onRender),
	// and does NOT run for abandoned concurrent renders (e.g. suspended components).
	// This prevents cursor state from leaking across render boundaries.
	useInsertionEffect(() => {
		context.setCursorPosition(positionRef.current);
		context.setLocalEchoHint(localEchoHintRef.current);
		return () => {
			context.setCursorPosition(undefined);
			context.setLocalEchoHint(undefined);
		};
	});

	return {setCursorPosition, setLocalEchoHint};
};

export default useCursor;
