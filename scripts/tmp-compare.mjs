// Temporary: the tests that fail on this system with the change and not without it.
import * as FS from "node:fs";
const read = (file) => new Map(JSON.parse(FS.readFileSync(file, "utf8")).testResults.flatMap((suite) => suite.assertionResults.length === 0 ? [[suite.name.split(/apps[\\/]server/)[1], suite.status]] : suite.assertionResults.map((test) => [`${suite.name.split(/apps[\\/]server/)[1]} > ${test.fullName}`, test.status])));
const [head, base] = [read("head.json"), read("base.json")];
const count = (tests, status) => [...tests.values()].filter((value) => value === status).length;
console.log("RESULT with the change", count(head, "passed"), "passed", count(head, "failed"), "failed; without it", count(base, "passed"), "passed", count(base, "failed"), "failed");
const worse = [...head].filter(([name, status]) => status === "failed" && base.get(name) !== "failed");
for (const [name] of worse) console.log("RESULT only with the change:", name, "| without:", base.get(name) ?? "no such test");
process.exit(worse.length === 0 ? 0 : 1);
