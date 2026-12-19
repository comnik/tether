import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
	worker: {
		name: "tether",
		compatibilityDate: "2026-01-01",
		entrypoint: "src/index.ts",
		env: {
			BLOBS: bindings.r2({
				name: "tether-blobs",
			}),
			AI: bindings.ai({
				dev: {
					remote: true,
				},
			}),
		},
		exports: {
			GroundedDomainDO: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
