// Checksums cover UTF-8 scripts with LF line endings.
&[
    Migration { version: 1, name: "baseline", checksum: "cac15d7de36f09f87bdfab97d1e59c691cf9257384d64b2a2726babba9b9e89d", sql: include_str!("001_baseline.sql") },
    Migration { version: 2, name: "graph", checksum: "884994116122b5332f6deb59ff05c0bf7827f918663ff67e07eaa1ac4d064e85", sql: include_str!("002_graph.sql") },
    Migration { version: 3, name: "inference", checksum: "3fb31e926a4ef8b0870bbd59c90008de54ff853519eee02ff819c92674a6eb35", sql: include_str!("003_inference.sql") },
    Migration { version: 4, name: "agent", checksum: "a0f0c292386369798cf5f83bfeb5b8dc04f5eb0535b8abbf3ad83ce6244773a1", sql: include_str!("004_agent.sql") },
]
