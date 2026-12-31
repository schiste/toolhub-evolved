// SPDX-License-Identifier: GPL-3.0-or-later

/** @typedef {{ x: number, y: number, vx: number, vy: number, groupValues?: (number | string)[] }} LayoutNode */
/** @typedef {{ x: number, y: number, strength: number }} Pull */

/**
 * Prepare ordered pulls once per viewport. Only resolved memberships count
 * toward the divisor, and repeated memberships contribute repeatedly.
 * @param {LayoutNode[]} nodes
 * @param {Array<{ id: number | string, size?: number }>} groups
 * @param {number} width
 * @param {number} height
 * @returns {Array<{node: LayoutNode, pulls: Pull[]}>}
 */
export function prepareAttraction(nodes, groups, width, height) {
	const visible = groups.filter((group) => String(group.id) !== "other");
	const radius = Math.min(width, height) * 0.3;
	/** @type {Map<string, Pull>} */
	const anchors = new Map();
	visible.forEach((group, index) => {
		const angle = (index / visible.length) * (Math.PI * 2);
		const size = Math.max(1, Number(group.size) || 1);
		const rarity = 1 + Math.log((1 + nodes.length) / (1 + size));
		anchors.set(String(group.id), {
			x: width / 2 + Math.cos(angle) * radius,
			y: height / 2 + Math.sin(angle) * radius,
			strength: 0.0045 * rarity
		});
	});
	if (anchors.size === 0) return [];
	const attractions = [];
	for (const node of nodes) {
		const pulls = [];
		for (const group of node.groupValues || []) {
			const anchor = anchors.get(String(group));
			if (anchor) pulls.push({ ...anchor });
		}
		if (pulls.length === 0) continue;
		for (const pull of pulls) pull.strength /= pulls.length;
		attractions.push({ node, pulls });
	}
	return attractions;
}

/**
 * Each pull depends only on its own live node and a fixed anchor.
 * @param {ReturnType<typeof prepareAttraction>} attractions
 */
export function applyGroupAttraction(attractions) {
	for (const { node, pulls } of attractions) {
		for (const { x, y, strength } of pulls) {
			node.vx += (x - node.x) * strength;
			node.vy += (y - node.y) * strength;
		}
	}
}

/** @param {LayoutNode} a @param {LayoutNode} b @param {number} [value] */
export function spring(a, b, value) {
	const weight = Math.max(0, Math.min(1, Number(value) || 0));
	return { a, b, rest: 96 - weight * 42, strength: 0.01 + weight * 0.03 };
}

/**
 * Apply centering, damping, and viewport bounds to one simulated node.
 * @param {{ x: number, y: number, vx: number, vy: number, pinned?: boolean }} node
 * @param {number} centerX
 * @param {number} centerY
 * @param {number} width
 * @param {number} height
 */
export function integrateNode(node, centerX, centerY, width, height) {
	if (node.pinned) {
		node.vx = 0;
		node.vy = 0;
		return;
	}
	node.vx += (centerX - node.x) * 0.002;
	node.vy += (centerY - node.y) * 0.002;
	node.vx *= 0.82;
	node.vy *= 0.82;
	node.x = Math.max(10, Math.min(width - 10, node.x + node.vx));
	node.y = Math.max(10, Math.min(height - 10, node.y + node.vy));
}

/** @param {unknown} value @returns {value is {x: number, y: number}} */
export function isLayoutPoint(value) {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		"x" in value &&
		"y" in value &&
		Number.isFinite(value.x) &&
		Number.isFinite(value.y)
	);
}
