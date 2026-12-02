namespace Enginia360.Modules.TaxManagement;

public static class TaxAuditChanges
{
    public static object Creation(IReadOnlyDictionary<string,object?> after)=>new {
        code=after["code"],before=(object?)null,
        after=new {
            code=after["code"],name=after["name"],description=after["description"],
            tax_type_code=after["tax_type_code"],country_iso_code=after["country_iso_code"],
            is_active=after["is_active"],version=after["version"],
            versions=((List<Dictionary<string,object?>>)after["versions"]!).Select(Fiscal).ToArray()
        }
    };

    public static object Metadata(IReadOnlyDictionary<string,object?> before,IReadOnlyDictionary<string,object?> after)
    {
        var previous=new Dictionary<string,object?> { ["version"]=before["version"] };
        var current=new Dictionary<string,object?> { ["version"]=after["version"] };
        foreach(var key in new[]{"name","description"}) {
            if(Equals(before[key],after[key])) continue;
            previous[key]=before[key];current[key]=after[key];
        }
        return new {code=after["code"],before=previous,after=current};
    }

    public static object? Period(IReadOnlyDictionary<string,object?>? row)=>row==null?null:new {
        id=row["id"],valid_from=row["valid_from"],valid_to=row["valid_to"]
    };

    public static object Fiscal(IReadOnlyDictionary<string,object?> row)=>new {
        id=row["id"],rate=row["rate"],treatment=row["treatment"],
        tax_nature_code_id=row["tax_nature_code_id"],tax_nature_code=row["tax_nature_code"],
        legal_reference=row["legal_reference"],valid_from=row["valid_from"],valid_to=row["valid_to"]
    };
}
