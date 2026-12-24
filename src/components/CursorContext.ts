import {createContext} from 'react';
import {type CursorPosition} from '../log-update.js';
import {type LocalEchoHint} from '../local-echo-hints.js';

export type Props = {
	/**
	Set the cursor position relative to the Ink output.

	Pass `undefined` to hide the cursor.
	*/
	readonly setCursorPosition: (position: CursorPosition | undefined) => void;

	/**
	Declare a local echo hint (OSC 7600) for the active cursor position.

	Pass `undefined` to turn hints off.
	*/
	readonly setLocalEchoHint: (hint: LocalEchoHint | undefined) => void;
};

// eslint-disable-next-line @typescript-eslint/naming-convention
const CursorContext = createContext<Props>({
	setCursorPosition() {},
	setLocalEchoHint() {},
});

CursorContext.displayName = 'InternalCursorContext';

export default CursorContext;
