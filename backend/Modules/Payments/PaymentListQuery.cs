using Enginia360.Shared.Validation;

namespace Enginia360.Modules.Payments;

internal sealed record PaymentListQuery(string Status,string Search,int Page,int PageSize)
{
    public const string Where="p.tenant_id=@t AND p.company_id=@c AND (@status='ALL' OR p.is_active=(@status='ACTIVE')) AND (@search='' OR strpos(lower(concat_ws(' ',p.code,p.name)),lower(@search))>0)";

    public static PaymentListQuery? Parse(HttpContext ctx)
    {
        var query=ctx.Request.Query;
        // Existing reference consumers intentionally receive all records, including historical values.
        if(!query.ContainsKey("status") && !query.ContainsKey("search") && !query.ContainsKey("page") && !query.ContainsKey("pageSize")) return null;
        string Parameter(string key,string fallback) {
            var value=query[key];Check.Require(value.Count<=1);
            return value.Count==0 ? fallback : value.ToString();
        }
        int Number(string key,string fallback,int max) {
            Check.Require(int.TryParse(Parameter(key,fallback),out var n) && n>=1 && n<=max);return n;
        }
        var status=Parameter("status","ACTIVE");Check.Require(status is "ACTIVE" or "INACTIVE" or "ALL");
        var search=Parameter("search","");Check.Require(search.Length<=200 && !search.Any(char.IsControl));
        return new(status,search.Trim(),Number("page","1",100000),Number("pageSize","25",100));
    }
    public (string Name,object? Value)[] Values(Guid tenant,Guid company)=>[("t",tenant),("c",company),("status",Status),("search",Search)];
    public (string Name,object? Value)[] PageValues((string Name,object? Value)[] values)=>[..values,("size",PageSize),("offset",(Page-1)*PageSize)];
}