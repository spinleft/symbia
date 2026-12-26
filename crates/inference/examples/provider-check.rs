//! Opt-in live check with a fixed public fixture. No database or member input.
use serde_json::json;
use symbia_inference::Budget;

#[tokio::main]
async fn main() -> Result<(), &'static str> {
    if std::env::args().nth(1).as_deref() != Some("--live") {
        return Err("Explicit --live required. This issues one provider request.");
    }
    let budget = Budget::load(false).map_err(|_| "Invalid model configuration")?;
    if !budget.ready() {
        return Err("Configure a public model and a positive public budget first");
    }
    let input = json!({
        "question":"Can another setting be chosen after the first trial?",
        "sources":[{"index":1,"text":"The kiln schedule is fixed for the day."},
            {"index":2,"text":"All twelve samples are processed together in one batch."}]
    });
    let response = budget.call("answer", &input, || unreachable!()).await;
    let content = response
        .result
        .ok_or(response.failure.unwrap_or("Provider unavailable"))?;
    let answer = content["blocks"][0]["body"]
        .as_str()
        .ok_or("Invalid answer")?;
    if answer.trim().is_empty() || answer.encode_utf16().count() > 6000 {
        return Err("Invalid answer length");
    }
    let tokens = response
        .total
        .filter(|v| *v > 0)
        .ok_or("Unconfirmed usage")?;
    println!(
        "Live answer verified · characters={} tokens={} prompt={:?} completion={:?}",
        answer.chars().count(),
        tokens,
        response.prompt,
        response.completion
    );
    Ok(())
}
