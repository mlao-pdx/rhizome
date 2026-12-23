import {
	type BddTreeOrderConfigureInput,
	configureBddNotebookNavigator,
	setBddNotebookNavigatorEnabled,
} from './bdd-tree-order-helpers';
import { defineProbe, ProbeError, requireDevRhizomePlugin } from './probe-harness';

export type BddTreeOrderInput =
	| {
			readonly action: 'setEnabled';
			readonly enabled: boolean;
	  }
	| {
			readonly action: 'configure';
			readonly patch: BddTreeOrderConfigureInput;
	  };

export interface BddTreeOrderOutput {
	readonly isActive: boolean;
	readonly rankCount: number;
	readonly orderDigest: string;
}

export default defineProbe<BddTreeOrderInput, BddTreeOrderOutput>(async ({ app, input }) => {
	const plugin = requireDevRhizomePlugin(app);
	if (input.action === 'setEnabled') {
		await setBddNotebookNavigatorEnabled(app, plugin, input.enabled);
		return {
			isActive: plugin.treeOrderIndex.isActive,
			rankCount: plugin.treeOrderIndex.size,
			orderDigest: plugin.treeOrderIndex.orderDigest,
		};
	}
	if (input.action === 'configure') {
		await configureBddNotebookNavigator(app, plugin, input.patch);
		return {
			isActive: plugin.treeOrderIndex.isActive,
			rankCount: plugin.treeOrderIndex.size,
			orderDigest: plugin.treeOrderIndex.orderDigest,
		};
	}
	throw new ProbeError(
		'INVALID_INPUT',
		`Unsupported bdd-tree-order action: ${JSON.stringify(input)}`,
	);
});
