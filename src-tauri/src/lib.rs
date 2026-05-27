use serde::{Deserialize, Serialize};

const INVESTMENT_GOAL_DOWN_PAYMENT_PERCENT: f64 = 20.0;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComparisonRequest {
  assumptions: Assumptions,
  lenders: Vec<LenderInput>,
  #[serde(default)]
  extra_payments: Vec<f64>,
  #[serde(default)]
  interest_rates: Vec<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Assumptions {
  purchase_price: f64,
  down_payment: f64,
  loan_term_years: u32,
  pmi_annual_rate: f64,
  property_tax_annual: f64,
  homeowners_insurance_annual: f64,
  hoa_monthly: f64,
  utilities_monthly: f64,
  other_monthly: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LenderInput {
  id: String,
  name: String,
  annual_rate: f64,
  estimated_fees: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ComparisonResponse {
  lenders: Vec<LenderInput>,
  rows: Vec<ComparisonRow>,
  charts: Vec<LenderChart>,
  rate_sensitivity: Vec<RateSensitivityPoint>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RateSensitivityPoint {
  annual_rate: f64,
  monthly_principal_interest: f64,
  total_interest: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ComparisonRow {
  key: String,
  label: String,
  section: String,
  format: ValueFormat,
  values: Vec<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum ValueFormat {
  Currency,
  Percentage,
  WholeNumber,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LenderChart {
  lender_id: String,
  lender_name: String,
  annual_rate: f64,
  monthly_principal_interest: f64,
  upfront_stock_investment: f64,
  scenarios: Vec<PayoffScenario>,
  stock_scenarios: Vec<InvestmentScenario>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PayoffScenario {
  extra_monthly_payment: f64,
  months_to_payoff: u32,
  total_interest: f64,
  points: Vec<PayoffPoint>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PayoffPoint {
  month: u32,
  balance: f64,
  cumulative_principal_paid: f64,
  cumulative_interest_paid: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InvestmentScenario {
  monthly_contribution: f64,
  months: u32,
  final_balance: f64,
  total_contributed: f64,
  earnings: f64,
  points: Vec<InvestmentPoint>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InvestmentPoint {
  month: u32,
  balance: f64,
  total_contributed: f64,
  earnings: f64,
}

#[derive(Debug)]
struct LenderMetrics {
  monthly_principal_interest: f64,
  total_interest: f64,
  initial_monthly_pmi: f64,
  pmi_months: u32,
  total_pmi: f64,
  yearly: Vec<YearSummary>,
}

#[derive(Clone, Debug, Default)]
struct YearSummary {
  principal_paid: f64,
  interest_paid: f64,
  ending_balance: f64,
}

#[tauri::command]
fn calculate_comparison(request: ComparisonRequest) -> Result<ComparisonResponse, String> {
  const STOCK_ANNUAL_RETURN: f64 = 8.0;

  let assumptions = sanitize_assumptions(request.assumptions);
  let lenders = request
    .lenders
    .into_iter()
    .map(sanitize_lender)
    .collect::<Vec<_>>();

  if lenders.is_empty() {
    return Err(String::from("Add at least one lender to compare offers."));
  }

  let lender_count = lenders.len();
  let loan_amount = (assumptions.purchase_price - assumptions.down_payment).max(0.0);
  let upfront_stock_investment = (
    assumptions.purchase_price * INVESTMENT_GOAL_DOWN_PAYMENT_PERCENT / 100.0
      - assumptions.down_payment
  )
  .max(0.0);
  let monthly_tax = assumptions.property_tax_annual / 12.0;
  let monthly_insurance = assumptions.homeowners_insurance_annual / 12.0;
  let months = assumptions.loan_term_years as usize * 12;
  let interest_rates = sanitize_interest_rates(request.interest_rates);

  let metrics = lenders
    .iter()
    .map(|lender| {
      calculate_lender_metrics(
        loan_amount,
        assumptions.purchase_price,
        assumptions.pmi_annual_rate,
        lender.annual_rate,
        months,
      )
    })
    .collect::<Vec<_>>();

  let extra_payments = sanitize_extra_payments(request.extra_payments);
  let scenario_payments = std::iter::once(0.0)
    .chain(extra_payments.iter().copied())
    .collect::<Vec<_>>();
  let rate_sensitivity = interest_rates
    .iter()
    .map(|annual_rate| {
      let rate_metrics = calculate_lender_metrics(
        loan_amount,
        assumptions.purchase_price,
        assumptions.pmi_annual_rate,
        *annual_rate,
        months,
      );

      RateSensitivityPoint {
        annual_rate: *annual_rate,
        monthly_principal_interest: rate_metrics.monthly_principal_interest,
        total_interest: rate_metrics.total_interest,
      }
    })
    .collect::<Vec<_>>();

  let charts = lenders
    .iter()
    .zip(&metrics)
    .map(|(lender, lender_metrics)| {
      let scenarios = scenario_payments
        .iter()
        .map(|extra_monthly_payment| {
          calculate_payoff_projection(
            loan_amount,
            lender.annual_rate,
            months,
            lender_metrics.monthly_principal_interest,
            *extra_monthly_payment,
          )
        })
        .collect::<Vec<_>>();

      let stock_scenarios = scenarios
        .iter()
        .map(|scenario| {
          calculate_investment_projection(
            upfront_stock_investment,
            STOCK_ANNUAL_RETURN,
            scenario.months_to_payoff as usize,
            scenario.extra_monthly_payment,
          )
        })
        .collect::<Vec<_>>();

      LenderChart {
        lender_id: lender.id.clone(),
        lender_name: lender.name.clone(),
        annual_rate: lender.annual_rate,
        monthly_principal_interest: lender_metrics.monthly_principal_interest,
        upfront_stock_investment,
        scenarios,
        stock_scenarios,
      }
    })
    .collect::<Vec<_>>();

  let total_monthly_housing = metrics
    .iter()
    .map(|lender| {
      lender.monthly_principal_interest
        + lender.initial_monthly_pmi
        + monthly_tax
        + monthly_insurance
        + assumptions.hoa_monthly
        + assumptions.utilities_monthly
        + assumptions.other_monthly
    })
    .collect::<Vec<_>>();

  let mut rows = vec![
    build_row(
      "purchasePrice",
      "Purchase price",
      "Loan setup",
      ValueFormat::Currency,
      repeat_value(lender_count, assumptions.purchase_price),
    ),
    build_row(
      "downPayment",
      "Down payment",
      "Loan setup",
      ValueFormat::Currency,
      repeat_value(lender_count, assumptions.down_payment),
    ),
    build_row(
      "loanAmount",
      "Loan amount",
      "Loan setup",
      ValueFormat::Currency,
      repeat_value(lender_count, loan_amount),
    ),
    build_row(
      "loanTermYears",
      "Loan term (years)",
      "Loan setup",
      ValueFormat::WholeNumber,
      repeat_value(lender_count, assumptions.loan_term_years as f64),
    ),
    build_row(
      "interestRate",
      "Interest rate",
      "Loan setup",
      ValueFormat::Percentage,
      lenders.iter().map(|lender| lender.annual_rate).collect(),
    ),
    build_row(
      "estimatedFees",
      "Estimated lender fees",
      "Loan setup",
      ValueFormat::Currency,
      lenders.iter().map(|lender| lender.estimated_fees).collect(),
    ),
    build_row(
      "monthlyPrincipalInterest",
      "Monthly principal + interest",
      "Monthly housing cost",
      ValueFormat::Currency,
      metrics
        .iter()
        .map(|lender| lender.monthly_principal_interest)
        .collect(),
    ),
    build_row(
      "monthlyPmi",
      "Monthly PMI at start",
      "Monthly housing cost",
      ValueFormat::Currency,
      metrics.iter().map(|lender| lender.initial_monthly_pmi).collect(),
    ),
    build_row(
      "monthlyPropertyTax",
      "Monthly property tax",
      "Monthly housing cost",
      ValueFormat::Currency,
      repeat_value(lender_count, monthly_tax),
    ),
    build_row(
      "monthlyHomeownersInsurance",
      "Monthly homeowners insurance",
      "Monthly housing cost",
      ValueFormat::Currency,
      repeat_value(lender_count, monthly_insurance),
    ),
    build_row(
      "monthlyHoa",
      "Monthly HOA",
      "Monthly housing cost",
      ValueFormat::Currency,
      repeat_value(lender_count, assumptions.hoa_monthly),
    ),
    build_row(
      "monthlyUtilities",
      "Monthly utilities",
      "Monthly housing cost",
      ValueFormat::Currency,
      repeat_value(lender_count, assumptions.utilities_monthly),
    ),
    build_row(
      "monthlyOther",
      "Monthly other costs",
      "Monthly housing cost",
      ValueFormat::Currency,
      repeat_value(lender_count, assumptions.other_monthly),
    ),
    build_row(
      "totalMonthlyHousing",
      "Starting total monthly housing cost",
      "Monthly housing cost",
      ValueFormat::Currency,
      total_monthly_housing,
    ),
    build_row(
      "pmiMonths",
      "PMI active months",
      "Lifetime financing",
      ValueFormat::WholeNumber,
      metrics.iter().map(|lender| lender.pmi_months as f64).collect(),
    ),
    build_row(
      "totalPmiPaid",
      "Total PMI paid",
      "Lifetime financing",
      ValueFormat::Currency,
      metrics.iter().map(|lender| lender.total_pmi).collect(),
    ),
    build_row(
      "totalInterest",
      "Total interest over loan",
      "Lifetime financing",
      ValueFormat::Currency,
      metrics.iter().map(|lender| lender.total_interest).collect(),
    ),
    build_row(
      "totalFinancingCost",
      "Interest + lender fees + PMI",
      "Lifetime financing",
      ValueFormat::Currency,
      lenders
        .iter()
        .zip(&metrics)
        .map(|(lender, lender_metrics)| {
          lender.estimated_fees + lender_metrics.total_interest + lender_metrics.total_pmi
        })
        .collect(),
    ),
  ];

  for year_index in 0..assumptions.loan_term_years as usize {
    let year_number = year_index + 1;

    rows.push(build_row(
      format!("year{year_number}PrincipalPaid"),
      format!("Year {year_number} principal paid"),
      "Yearly amortization",
      ValueFormat::Currency,
      metrics
        .iter()
        .map(|lender| lender.yearly[year_index].principal_paid)
        .collect(),
    ));

    rows.push(build_row(
      format!("year{year_number}InterestPaid"),
      format!("Year {year_number} interest paid"),
      "Yearly amortization",
      ValueFormat::Currency,
      metrics
        .iter()
        .map(|lender| lender.yearly[year_index].interest_paid)
        .collect(),
    ));

    rows.push(build_row(
      format!("year{year_number}EndingBalance"),
      format!("Year {year_number} ending balance"),
      "Yearly amortization",
      ValueFormat::Currency,
      metrics
        .iter()
        .map(|lender| lender.yearly[year_index].ending_balance)
        .collect(),
    ));
  }

  Ok(ComparisonResponse {
    lenders,
    rows,
    charts,
    rate_sensitivity,
  })
}

fn sanitize_assumptions(assumptions: Assumptions) -> Assumptions {
  Assumptions {
    purchase_price: sanitize_amount(assumptions.purchase_price),
    down_payment: sanitize_amount(assumptions.down_payment),
    loan_term_years: assumptions.loan_term_years.max(1),
    pmi_annual_rate: sanitize_amount(assumptions.pmi_annual_rate),
    property_tax_annual: sanitize_amount(assumptions.property_tax_annual),
    homeowners_insurance_annual: sanitize_amount(assumptions.homeowners_insurance_annual),
    hoa_monthly: sanitize_amount(assumptions.hoa_monthly),
    utilities_monthly: sanitize_amount(assumptions.utilities_monthly),
    other_monthly: sanitize_amount(assumptions.other_monthly),
  }
}

fn sanitize_lender(lender: LenderInput) -> LenderInput {
  let trimmed_name = lender.name.trim();

  LenderInput {
    id: lender.id,
    name: if trimmed_name.is_empty() {
      String::from("Unnamed lender")
    } else {
      trimmed_name.to_string()
    },
    annual_rate: sanitize_amount(lender.annual_rate),
    estimated_fees: sanitize_amount(lender.estimated_fees),
  }
}

fn sanitize_interest_rates(interest_rates: Vec<f64>) -> Vec<f64> {
  let mut sanitized = interest_rates
    .into_iter()
    .map(sanitize_amount)
    .filter(|rate| *rate > 0.0)
    .collect::<Vec<_>>();

  sanitized.sort_by(f64::total_cmp);
  sanitized.dedup_by(|left, right| (*left - *right).abs() < 0.000_1);

  if sanitized.is_empty() {
    vec![4.0, 5.0, 6.0, 7.0]
  } else {
    sanitized
  }
}

fn sanitize_amount(value: f64) -> f64 {
  if value.is_finite() {
    value.max(0.0)
  } else {
    0.0
  }
}

fn sanitize_extra_payments(extra_payments: Vec<f64>) -> Vec<f64> {
  let mut sanitized = Vec::new();

  for extra_payment in extra_payments {
    let next_amount = sanitize_amount(extra_payment);

    if next_amount <= f64::EPSILON {
      continue;
    }

    if !sanitized
      .iter()
      .any(|existing| (existing - next_amount).abs() < 0.005)
    {
      sanitized.push(next_amount);
    }
  }

  sanitized
}

fn repeat_value(count: usize, value: f64) -> Vec<f64> {
  vec![value; count]
}

fn build_row(
  key: impl Into<String>,
  label: impl Into<String>,
  section: impl Into<String>,
  format: ValueFormat,
  values: Vec<f64>,
) -> ComparisonRow {
  ComparisonRow {
    key: key.into(),
    label: label.into(),
    section: section.into(),
    format,
    values,
  }
}

fn calculate_monthly_payment(loan_amount: f64, annual_rate: f64, months: usize) -> f64 {
  if loan_amount <= f64::EPSILON || months == 0 {
    return 0.0;
  }

  let monthly_rate = annual_rate / 100.0 / 12.0;

  if monthly_rate.abs() <= f64::EPSILON {
    loan_amount / months as f64
  } else {
    loan_amount * monthly_rate / (1.0 - (1.0 + monthly_rate).powf(-(months as f64)))
  }
}

fn calculate_payoff_projection(
  loan_amount: f64,
  annual_rate: f64,
  months: usize,
  scheduled_payment: f64,
  extra_monthly_payment: f64,
) -> PayoffScenario {
  if loan_amount <= f64::EPSILON || months == 0 {
    return PayoffScenario {
      extra_monthly_payment,
      months_to_payoff: 0,
      total_interest: 0.0,
      points: vec![PayoffPoint {
        month: 0,
        balance: 0.0,
        cumulative_principal_paid: 0.0,
        cumulative_interest_paid: 0.0,
      }],
    };
  }

  let monthly_rate = annual_rate / 100.0 / 12.0;
  let total_payment = scheduled_payment + extra_monthly_payment;
  let mut total_interest = 0.0;
  let mut remaining_balance = loan_amount;
  let mut month = 0usize;
  let mut cumulative_principal_paid = 0.0;
  let mut cumulative_interest_paid = 0.0;
  let mut points = vec![PayoffPoint {
    month: 0,
    balance: loan_amount,
    cumulative_principal_paid,
    cumulative_interest_paid,
  }];

  while month < months && remaining_balance > 0.01 {
    month += 1;

    let interest_paid = if monthly_rate.abs() <= f64::EPSILON {
      0.0
    } else {
      remaining_balance * monthly_rate
    };

    let principal_paid = (total_payment - interest_paid)
      .max(0.0)
      .min(remaining_balance);

    remaining_balance = (remaining_balance - principal_paid).max(0.0);
    total_interest += interest_paid;
    cumulative_principal_paid += principal_paid;
    cumulative_interest_paid += interest_paid;
    points.push(PayoffPoint {
      month: month as u32,
      balance: remaining_balance,
      cumulative_principal_paid,
      cumulative_interest_paid,
    });
  }

  PayoffScenario {
    extra_monthly_payment,
    months_to_payoff: month as u32,
    total_interest,
    points,
  }
}

fn calculate_investment_projection(
  upfront_investment: f64,
  annual_return: f64,
  months: usize,
  monthly_contribution: f64,
) -> InvestmentScenario {
  let monthly_return = annual_return / 100.0 / 12.0;
  let mut balance = upfront_investment;
  let mut total_contributed = upfront_investment;
  let mut points = vec![InvestmentPoint {
    month: 0,
    balance,
    total_contributed,
    earnings: 0.0,
  }];

  for month in 1..=months {
    balance *= 1.0 + monthly_return;
    balance += monthly_contribution;
    total_contributed += monthly_contribution;
    points.push(InvestmentPoint {
      month: month as u32,
      balance,
      total_contributed,
      earnings: (balance - total_contributed).max(0.0),
    });
  }

  InvestmentScenario {
    monthly_contribution,
    months: months as u32,
    final_balance: balance,
    total_contributed,
    earnings: (balance - total_contributed).max(0.0),
    points,
  }
}

fn calculate_lender_metrics(
  loan_amount: f64,
  purchase_price: f64,
  pmi_annual_rate: f64,
  annual_rate: f64,
  months: usize,
) -> LenderMetrics {
  let year_count = (months + 11) / 12;
  let initial_monthly_pmi = if purchase_price > f64::EPSILON
    && loan_amount / purchase_price > 0.8
    && pmi_annual_rate > f64::EPSILON
  {
    loan_amount * pmi_annual_rate / 100.0 / 12.0
  } else {
    0.0
  };

  if loan_amount <= f64::EPSILON || months == 0 {
    return LenderMetrics {
      monthly_principal_interest: 0.0,
      total_interest: 0.0,
      initial_monthly_pmi,
      pmi_months: 0,
      total_pmi: 0.0,
      yearly: vec![YearSummary::default(); year_count],
    };
  }

  let monthly_rate = annual_rate / 100.0 / 12.0;
  let monthly_payment = calculate_monthly_payment(loan_amount, annual_rate, months);

  let mut total_interest = 0.0;
  let mut total_pmi = 0.0;
  let mut pmi_months = 0u32;
  let mut remaining_balance = loan_amount;
  let mut yearly = Vec::with_capacity(year_count);
  let mut current_year = YearSummary::default();

  for installment in 0..months {
    if initial_monthly_pmi > f64::EPSILON
      && purchase_price > f64::EPSILON
      && remaining_balance / purchase_price > 0.8
    {
      total_pmi += initial_monthly_pmi;
      pmi_months += 1;
    }

    let interest_paid = if monthly_rate.abs() <= f64::EPSILON {
      0.0
    } else {
      remaining_balance * monthly_rate
    };

    let principal_paid = if installment + 1 == months {
      remaining_balance
    } else {
      (monthly_payment - interest_paid)
        .max(0.0)
        .min(remaining_balance)
    };

    remaining_balance = (remaining_balance - principal_paid).max(0.0);
    total_interest += interest_paid;
    current_year.principal_paid += principal_paid;
    current_year.interest_paid += interest_paid;
    current_year.ending_balance = remaining_balance;

    if (installment + 1) % 12 == 0 || installment + 1 == months {
      yearly.push(current_year.clone());
      current_year = YearSummary::default();
    }
  }

  LenderMetrics {
    monthly_principal_interest: monthly_payment,
    total_interest,
    initial_monthly_pmi,
    pmi_months,
    total_pmi,
    yearly,
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .invoke_handler(tauri::generate_handler![calculate_comparison])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
  use super::{
    calculate_investment_projection, calculate_lender_metrics, calculate_payoff_projection,
    sanitize_extra_payments, sanitize_interest_rates,
  };

  #[test]
  fn zero_rate_loans_do_not_accumulate_interest() {
    let metrics = calculate_lender_metrics(120_000.0, 150_000.0, 0.0, 0.0, 12);

    assert!((metrics.monthly_principal_interest - 10_000.0).abs() < 0.000_001);
    assert!(metrics.total_interest.abs() < 0.000_001);
    assert!(metrics.yearly[0].ending_balance.abs() < 0.000_001);
  }

  #[test]
  fn amortization_reaches_near_zero_balance() {
    let metrics = calculate_lender_metrics(380_000.0, 475_000.0, 0.55, 6.15, 360);

    assert_eq!(metrics.yearly.len(), 30);
    assert!(metrics.yearly[0].principal_paid > 0.0);
    assert!(metrics.yearly[0].interest_paid > metrics.yearly[0].principal_paid);
    assert!(metrics.yearly.last().unwrap().ending_balance < 0.01);
  }

  #[test]
  fn extra_payment_shortens_payoff() {
    let metrics = calculate_lender_metrics(380_000.0, 475_000.0, 0.55, 6.15, 360);
    let baseline = calculate_payoff_projection(380_000.0, 6.15, 360, metrics.monthly_principal_interest, 0.0);
    let accelerated =
      calculate_payoff_projection(380_000.0, 6.15, 360, metrics.monthly_principal_interest, 300.0);

    assert!(accelerated.months_to_payoff < baseline.months_to_payoff);
    assert!(accelerated.total_interest < baseline.total_interest);
    assert!(accelerated.points.last().unwrap().cumulative_principal_paid >= 379_999.0);
  }

  #[test]
  fn duplicate_or_zero_extra_payments_are_removed() {
    let sanitized = sanitize_extra_payments(vec![0.0, 100.0, 100.0, 300.0, -50.0]);

    assert_eq!(sanitized, vec![100.0, 300.0]);
  }

  #[test]
  fn upfront_and_monthly_investing_grows_at_positive_return() {
    let investment = calculate_investment_projection(10_000.0, 8.0, 120, 300.0);

    assert!(investment.final_balance > investment.total_contributed);
    assert!(investment.earnings > 0.0);
  }

  #[test]
  fn interest_rates_are_sorted_deduplicated_and_defaulted() {
    assert_eq!(sanitize_interest_rates(vec![6.5, 5.0, 6.5, -1.0]), vec![5.0, 6.5]);
    assert_eq!(sanitize_interest_rates(vec![]), vec![4.0, 5.0, 6.0, 7.0]);
  }
}
