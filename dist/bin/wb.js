#!/usr/bin/env node
import { main } from "../src/cli.js";
try {
    process.exitCode = await main(process.argv.slice(2));
}
catch (e) {
    console.error(`wb: ${e.message}`);
    process.exitCode = 1;
}
