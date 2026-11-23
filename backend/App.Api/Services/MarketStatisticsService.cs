using System.Globalization;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;

namespace Standalone.Api.Services;

public sealed record ReportedMetric(double Value, string? Currency, DateOnly Date);

public sealed partial class MarketDataService
{
    private static readonly Dictionary<string, string> StatisticFields = new()
    {
        ["trailingMarketCap"] = "marketCap",
        ["trailingPeRatio"] = "peRatio",
        ["trailingDividendYield"] = "dividendYield",
        ["trailingPbRatio"] = "priceBook",
        ["trailingPsRatio"] = "priceSales",
        ["trailingDilutedEPS"] = "dilutedEps",
        ["trailingEnterpriseValue"] = "enterpriseValue",
    };

    public async Task<Dictionary<string, ReportedMetric>?> GetStatisticsAsync(string symbol, CancellationToken cancellationToken)
    {
        return await cache.GetOrCreateAsync($"market:statistics:{symbol.ToUpperInvariant()}", async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(1);
            var end = DateTimeOffset.UtcNow;
            var escaped = Uri.EscapeDataString(symbol);
            var fields = string.Join(",", StatisticFields.Keys);
            var url = $"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{escaped}?symbol={escaped}&type={fields}&period1={end.AddDays(-180).ToUnixTimeSeconds()}&period2={end.ToUnixTimeSeconds()}";
            var json = await GetAsync(url, cancellationToken);
            return json is null ? null : ParseStatistics(json);
        });
    }

    private static Dictionary<string, ReportedMetric> ParseStatistics(string json)
    {
        var metrics = new Dictionary<string, ReportedMetric>();
        try
        {
            using var document = JsonDocument.Parse(json);
            if (!document.RootElement.TryGetProperty("timeseries", out var series) ||
                !series.TryGetProperty("result", out var results) || results.ValueKind != JsonValueKind.Array)
                throw new MarketDataUnavailableException("Yahoo Finance did not return a statistics response.");

            foreach (var result in results.EnumerateArray())
            {
                foreach (var field in result.EnumerateObject())
                {
                    if (!StatisticFields.TryGetValue(field.Name, out var name) || field.Value.ValueKind != JsonValueKind.Array) continue;
                    foreach (var point in field.Value.EnumerateArray())
                    {
                        if (point.ValueKind != JsonValueKind.Object ||
                            !DateOnly.TryParseExact(Text(point, "asOfDate"), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)) continue;
                        if (metrics.TryGetValue(name, out var previous) && previous.Date > date) continue;
                        var value = point.TryGetProperty("reportedValue", out var reported) && reported.ValueKind == JsonValueKind.Object
                            ? Number(reported, "raw") : Number(point, "dataValue");
                        if (value.HasValue) metrics[name] = new ReportedMetric(value.Value, Text(point, "currencyCode"), date);
                    }
                }
            }
            return metrics;
        }
        catch (JsonException error)
        {
            throw new MarketDataUnavailableException("Yahoo Finance returned invalid statistics.", error);
        }
    }
}
