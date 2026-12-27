//! PostgreSQL storage. Multi-statement public projections use a read-only
//! snapshot. Startup installs only the identities needed by the instance.
mod discussion;
pub mod graph;
mod migration;
pub use migration::{migrate, verify};
mod public;
mod search;
mod seed;
pub use public::{image, items, query, query_with_analysis, query_with_discussion, state, tasks};
pub use search::{expanded, search_practices, terms};
pub use seed::seed;
