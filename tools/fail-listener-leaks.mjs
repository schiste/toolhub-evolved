// SPDX-License-Identifier: GPL-3.0-or-later
import process from "node:process";

process.on("warning", (warning) => {
	if (warning.name === "MaxListenersExceededWarning") throw warning;
});
