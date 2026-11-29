//! Approximate creation dates (ADR 0009): a partial value plus a precision, never padded.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DatePrecision {
    Day,
    Month,
    Year,
    Unknown,
}

impl DatePrecision {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "day" => Some(Self::Day),
            "month" => Some(Self::Month),
            "year" => Some(Self::Year),
            "unknown" => Some(Self::Unknown),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Day => "day",
            Self::Month => "month",
            Self::Year => "year",
            Self::Unknown => "unknown",
        }
    }
}

/// A creation date as precisely as it is known.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct PartialDate {
    /// `YYYY`, `YYYY-MM` or `YYYY-MM-DD` according to `precision`; null when unknown.
    pub value: Option<String>,
    pub precision: DatePrecision,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidDate;

impl PartialDate {
    pub const fn unknown() -> Self {
        Self {
            value: None,
            precision: DatePrecision::Unknown,
        }
    }

    /// Validates that the value has exactly the shape its precision allows and names a real date.
    pub fn new(value: Option<&str>, precision: DatePrecision) -> Result<Self, InvalidDate> {
        let date = Self {
            value: value.map(str::to_owned),
            precision,
        };
        match (date.parts(), precision, value) {
            (None, DatePrecision::Unknown, None) => Ok(date),
            (Some(_), DatePrecision::Day | DatePrecision::Month | DatePrecision::Year, _) => {
                Ok(date)
            }
            _ => Err(InvalidDate),
        }
    }

    /// The earliest day the partial date allows, used for sorting. `None` when unknown:
    /// unknown dates are grouped separately, never placed at a made-up position.
    pub fn earliest(&self) -> Option<(u16, u8, u8)> {
        self.parts()
            .map(|(year, month, day)| (year, month.unwrap_or(1), day.unwrap_or(1)))
    }

    /// Parsed components, present only as far as the precision goes.
    fn parts(&self) -> Option<(u16, Option<u8>, Option<u8>)> {
        let value = self.value.as_deref()?;
        let fields: Vec<&str> = value.split('-').collect();
        let widths: &[usize] = match self.precision {
            DatePrecision::Day => &[4, 2, 2],
            DatePrecision::Month => &[4, 2],
            DatePrecision::Year => &[4],
            DatePrecision::Unknown => return None,
        };
        if fields.len() != widths.len() {
            return None;
        }
        let mut numbers = [0u16; 3];
        for (index, (field, width)) in fields.iter().zip(widths).enumerate() {
            if field.len() != *width || !field.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            numbers[index] = field.parse().ok()?;
        }
        let year = numbers[0];
        if year == 0 {
            return None;
        }
        let month = (fields.len() >= 2).then_some(numbers[1]);
        let day = (fields.len() == 3).then_some(numbers[2]);
        if let Some(month) = month {
            if !(1..=12).contains(&month) {
                return None;
            }
            if let Some(day) = day
                && !(1..=days_in_month(year, month)).contains(&day)
            {
                return None;
            }
        }
        Some((year, month.map(|m| m as u8), day.map(|d| d as u8)))
    }
}

fn days_in_month(year: u16, month: u16) -> u16 {
    match month {
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => {
            29
        }
        2 => 28,
        _ => 31,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(value: &str, precision: DatePrecision) -> Result<PartialDate, InvalidDate> {
        PartialDate::new(Some(value), precision)
    }

    #[test]
    fn accepts_each_precision_without_padding() {
        assert_eq!(
            date("2024", DatePrecision::Year).unwrap().value.as_deref(),
            Some("2024")
        );
        assert_eq!(
            date("2024-07", DatePrecision::Month)
                .unwrap()
                .value
                .as_deref(),
            Some("2024-07")
        );
        assert!(date("2024-02-29", DatePrecision::Day).is_ok());
        assert_eq!(
            PartialDate::new(None, DatePrecision::Unknown).unwrap(),
            PartialDate::unknown()
        );
    }

    #[test]
    fn rejects_values_that_do_not_match_the_precision() {
        assert!(date("2024-07-01", DatePrecision::Month).is_err());
        assert!(date("2024-07", DatePrecision::Day).is_err());
        assert!(date("2024-07", DatePrecision::Year).is_err());
        assert!(date("2024", DatePrecision::Unknown).is_err());
        assert!(PartialDate::new(None, DatePrecision::Year).is_err());
    }

    #[test]
    fn rejects_impossible_dates() {
        for bad in [
            "2023-02-29",
            "1900-02-29",
            "2024-13-01",
            "2024-00-10",
            "2024-04-31",
            "2024-01-00",
            "0000-01-01",
            "24-01-01",
            "2024-1-1",
            "2024-01-0x",
            "+024-01-01",
        ] {
            assert!(date(bad, DatePrecision::Day).is_err(), "{bad}");
        }
        assert!(date("2000-02-29", DatePrecision::Day).is_ok());
    }

    #[test]
    fn every_real_day_of_a_leap_and_a_common_year_is_accepted() {
        for (year, expected) in [(2024u16, 366), (2025, 365)] {
            let mut count = 0;
            for month in 1..=12u16 {
                for day in 1..=31u16 {
                    let text = format!("{year:04}-{month:02}-{day:02}");
                    if date(&text, DatePrecision::Day).is_ok() {
                        count += 1;
                    }
                }
            }
            assert_eq!(count, expected);
        }
    }

    #[test]
    fn sorts_by_earliest_possible_day_and_keeps_unknown_apart() {
        let year = date("2024", DatePrecision::Year).unwrap();
        let month = date("2024-07", DatePrecision::Month).unwrap();
        let day = date("2024-07-15", DatePrecision::Day).unwrap();
        assert_eq!(year.earliest(), Some((2024, 1, 1)));
        assert_eq!(month.earliest(), Some((2024, 7, 1)));
        assert_eq!(day.earliest(), Some((2024, 7, 15)));
        assert!(year.earliest() < month.earliest() && month.earliest() < day.earliest());
        assert_eq!(PartialDate::unknown().earliest(), None);
    }

    #[test]
    fn precision_round_trips_through_text() {
        for precision in [
            DatePrecision::Day,
            DatePrecision::Month,
            DatePrecision::Year,
            DatePrecision::Unknown,
        ] {
            assert_eq!(DatePrecision::parse(precision.as_str()), Some(precision));
        }
        assert_eq!(DatePrecision::parse("season"), None);
    }
}
