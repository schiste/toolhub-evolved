// SPDX-License-Identifier: GPL-3.0-or-later
import { isFav, demoLists } from "../core/store.js";
import { renderFavoriteButton } from "../molecules/favbtn.js";
import { renderSaveMenu } from "../molecules/savemenu.js";

/** @param {string} name @param {Parameters<typeof renderFavoriteButton>[2]} [options] */
export function favBtn(name, options) {
	return renderFavoriteButton(name, isFav(name), options);
}

/** @param {string} name */
export function saveToListControl(name) {
	return renderSaveMenu(name, demoLists());
}
