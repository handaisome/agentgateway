use std::path::Path;

fn main() {
	println!("cargo::rustc-check-cfg=cfg(ui_assets)");
	// A frontend/backend split deployment builds the proxy without the embedded UI even
	// when ui/dist happens to exist; set AGENTGATEWAY_NO_UI=1 to opt out explicitly.
	// See examples/frontend-backend-split.
	println!("cargo::rerun-if-env-changed=AGENTGATEWAY_NO_UI");
	let no_ui = std::env::var_os("AGENTGATEWAY_NO_UI").is_some();
	let dist = Path::new("../../ui/dist");
	if std::env::var_os("CARGO_FEATURE_UI").is_some() {
		// With the `ui` feature and no assets, include_dir! fails the build.
		println!("cargo::rustc-cfg=ui_assets");
		println!("cargo::rerun-if-changed={}", dist.display());
	} else if dist.join("index.html").exists() && !no_ui {
		println!("cargo::rustc-cfg=ui_assets");
		println!("cargo::rerun-if-changed={}", dist.display());
	} else {
		// Watching a missing path would rerun this (and relink) on every build, so a new
		// ui/dist is only picked up once something else in this crate changes.
		println!("cargo::rerun-if-changed=build.rs");
		if no_ui {
			println!("cargo::warning=AGENTGATEWAY_NO_UI set; building without the UI");
		} else {
			println!("cargo::warning=ui/dist not found; building without the UI");
		}
	}
}
