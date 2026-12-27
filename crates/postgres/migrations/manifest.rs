// Checksums cover UTF-8 scripts with LF line endings.
&[
    Migration { version: 1, name: "baseline", checksum: "cac15d7de36f09f87bdfab97d1e59c691cf9257384d64b2a2726babba9b9e89d", sql: include_str!("001_baseline.sql") },
    Migration { version: 2, name: "graph", checksum: "884994116122b5332f6deb59ff05c0bf7827f918663ff67e07eaa1ac4d064e85", sql: include_str!("002_graph.sql") },
    Migration { version: 3, name: "inference", checksum: "3fb31e926a4ef8b0870bbd59c90008de54ff853519eee02ff819c92674a6eb35", sql: include_str!("003_inference.sql") },
    Migration { version: 4, name: "agent", checksum: "a0f0c292386369798cf5f83bfeb5b8dc04f5eb0535b8abbf3ad83ce6244773a1", sql: include_str!("004_agent.sql") },
    Migration { version: 5, name: "knowledge", checksum: "283526d9a3980064be3223dc3aca02c3fedbc1b16a481162407e3f2b492b7f85", sql: include_str!("005_knowledge.sql") },
    Migration { version: 6, name: "knowledge_automation", checksum: "de260aa366473cc5cce87e746725712c0baf36a24cc27ca7065e0710540fca9f", sql: include_str!("006_knowledge_automation.sql") },
    Migration { version: 7, name: "knowledge_history", checksum: "83ceddc5f85273db2c24c77252c917eaeb71a8983a938ff1715767a3c0d52ede", sql: include_str!("007_knowledge_history.sql") },
    Migration { version: 8, name: "profile", checksum: "62a6764867663b39016e3910b4695288f1362785787ec03da7e0d3b5afabb00b", sql: include_str!("008_profile.sql") },
    Migration { version: 9, name: "workspace", checksum: "997a4a9afe0bee1d8afc7fc553aa189a844d4677573056e2962a1b0fd05c1faf", sql: include_str!("009_workspace.sql") },
    Migration { version: 10, name: "pending_media", checksum: "ef49680675a6e5a1cd972bdd80030122e34971f9b8506e77df5d867ad4f6a4f5", sql: include_str!("010_pending_media.sql") },
    Migration { version: 11, name: "workspace_lifecycle", checksum: "30e5e160dca61c9883650f5da3497732f2e14104805043d6e87a0466a7056e2f", sql: include_str!("011_workspace_lifecycle.sql") },
    Migration { version: 12, name: "admin_reports", checksum: "36767d8f7a7272008c182560968e78a0a16d9e7a51e5fff5db52a8b8ba36c037", sql: include_str!("012_admin_reports.sql") },
]
