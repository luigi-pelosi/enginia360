using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.AccessControl;
using Enginia360.Modules.Identity;
using Enginia360.Modules.Organizations;
using Enginia360.Shared.Validation;
using GeographyCatalog = global::Enginia360.Modules.Geography.Geography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;

namespace Enginia360.Api.Resources;

public static class DataEndpoints
{
    public static void Map(WebApplication app)
    {
        Enginia360.Modules.BusinessPartners.BusinessPartnerEndpoints.Map(app);
        Enginia360.Modules.BusinessPartners.BusinessPartnerCompanyEndpoints.Map(app);
        RoleCompanyEndpoints.Map(app);
        Enginia360.Modules.Numbering.BusinessPartnerNumbering.Map(app);
        app.MapGet("/api/resources",(HttpContext ctx) => Results.Ok(Resources.All.Values.Select(r => new {r.Key,r.Fields,ReadOnly=Resources.MetaReadOnly(r,Security.State(ctx).User)})));
        app.MapGet("/api/data/{resource}",async (HttpContext ctx,AppDb db,string resource) => {
            var r=Resources.Get(resource); var state=Security.State(ctx); await Security.AuthorizeResource(ctx,r,"read");
            var tenant=state.Tenant(ctx,resource);
            var page=ParseInt(ctx,"page",1,1,100000); var size=ParseInt(ctx,"pageSize",25,1,100);
            var search=ctx.Request.Query["search"].ToString(); Check.Require(search.Length <=200 && !search.Contains('\0'));
            var statusPredicate="true";
            // Omission keeps reference, association and edit recovery reads unfiltered.
            if(ctx.Request.Query.TryGetValue("status",out var statuses)) {
                Check.Require(statuses.Count==1 && r.Fields.Any(f=>f.Name=="is_enabled" && f.Type=="boolean"));
                statusPredicate=statuses[0] switch {
                    "ACTIVE" => "is_enabled",
                    "INACTIVE" => "NOT is_enabled",
                    "ALL" => "true",
                    _ => throw new ApiException(400,"validation_error")
                };
            }
            var searchField=GeographyCatalog.SearchExpression(r);
            var scope=Resources.ListScope(r,state.User);
            var match=Resources.IsGlobalMaster(resource) ? $"strpos({GeographyCatalog.FoldSearch(searchField)},{GeographyCatalog.FoldSearch("@search")}) > 0" : $"strpos(lower({searchField}),lower(@search)) > 0";
            var where=$"({scope}) AND ({statusPredicate}) AND (@search='' OR {match})";
            var total=await db.Scalar($"SELECT count(*) FROM {SqlNames.Table(r.Table)} WHERE {where}",("tenant",tenant),("search",search),("viewer",state.User.Id));
            var order=Resources.IsGlobalMaster(resource) ? "lower(name),"+(resource=="cities" ? "postal_code," : resource=="currencies" ? "code," : "iso_code,")+"id" : "created_at,id";
            await using var cmd=await db.Command($"SELECT {Resources.Projection(r)} FROM {SqlNames.Table(r.Table)} t WHERE {where} ORDER BY {order} LIMIT @size OFFSET @offset",("tenant",tenant),("search",search),("viewer",state.User.Id),("size",size),("offset",(page-1)*size));
            await using var reader=await cmd.ExecuteReaderAsync(); var items=new List<JsonElement>();
            while(await reader.ReadAsync()) items.Add(JsonSerializer.Deserialize<JsonElement>(reader.GetString(0)));
            return Results.Ok(new {items,total,page,pageSize=size});
        });
        app.MapPost("/api/data/{resource}/save",(HttpContext ctx,AppDb db,string resource,JsonElement body) => Save(ctx,db,resource,null,body));
        app.MapPut("/api/data/{resource}/{id:guid}/save",(HttpContext ctx,AppDb db,string resource,Guid id,JsonElement body) => Save(ctx,db,resource,id,body));
        app.MapGet("/api/data/purchasing-organizations/{id:guid}/coverage",async (HttpContext ctx,AppDb db,Guid id) => {
            await Security.Authorize(ctx,"purchasing-organizations.read");
            var tenant=Security.State(ctx).Tenant(ctx,"purchasing-organizations")!.Value;
            await Resources.EnsureRow(db,Resources.Get("purchasing-organizations"),id,tenant);
            return Results.Ok(new {coverage=await PurchasingCoverage.Read(db,tenant,id)});
        });
        app.MapPost("/api/data/{resource}",async (HttpContext ctx,AppDb db,string resource,JsonElement body) => {
            var r=Resources.Get(resource); var state=Security.State(ctx); await Security.AuthorizeResource(ctx,r,"create"); var tenant=state.Tenant(ctx,resource);
            var after=await Create(db,r,state,tenant,Resources.Validate(r,body,true));
            return Results.Json(after,statusCode:201);
        });
        app.MapPut("/api/data/{resource}/{id:guid}",async (HttpContext ctx,AppDb db,string resource,Guid id,JsonElement body) => {
            var r=Resources.Get(resource); var state=Security.State(ctx); await Security.AuthorizeResource(ctx,r,"update"); var tenant=state.Tenant(ctx,resource);
            var (values,expected)=CurrencyValues(r,body);
            var after=await Update(db,r,state,tenant,id,Resources.Validate(r,values,false),expected);
            return Results.Ok(after);
        });
        app.MapDelete("/api/data/{resource}/{id:guid}",async (HttpContext ctx,AppDb db,string resource,Guid id) => {
            var r=Resources.Get(resource); var state=Security.State(ctx); await Security.AuthorizeResource(ctx,r,"delete"); var tenant=state.Tenant(ctx,resource);
            var before=await Resources.Row(db,r,id,tenant);
            Check.Require(before.HasValue,404,"not_found");
            PurchasingCoverage.Entry[]? coverage=null;
            if(resource=="purchasing-organizations") {
                coverage=await PurchasingCoverage.Read(db,tenant!.Value,id);
                await PurchasingCoverage.Remove(db,tenant.Value,id);
            }
            // Solo le voci applicative vengono rimosse: ogni altro riferimento resta RESTRICT.
            if(resource == "tenants") await db.Execute("DELETE FROM foundation.permission WHERE tenant_id=@id AND is_system",("id",id));
            var changed=await db.Execute($"DELETE FROM {SqlNames.Table(r.Table)} WHERE id=@id AND {Resources.Scope(r)}",("id",id),("tenant",tenant));
            Check.Require(changed==1,404,"not_found");
            var details=AuditDetails(r,AuditActor(state.User),before,null);
            if(coverage!=null) details.Add("coverage",coverage);
            await db.Audit(state.User.Id,tenant,"delete",resource,id,details);
            return Results.NoContent();
        });
        app.MapGet("/api/links/{relation}/{ownerId:guid}",async (HttpContext ctx,AppDb db,string relation,Guid ownerId) => {
            Check.Require(Resources.Links.TryGetValue(relation,out var link),404,"not_found");
            var state=Security.State(ctx); await Security.Authorize(ctx,link!.OwnerResource+".read"); var tenant=state.Tenant(ctx,link.OwnerResource);
            await Resources.EnsureRow(db,Resources.Get(link.OwnerResource),ownerId,tenant);
            var ids=await LinkIds(db,link,ownerId,tenant,true);
            return Results.Ok(new {ids});
        });
        app.MapPut("/api/links/{relation}/{ownerId:guid}",async (HttpContext ctx,AppDb db,string relation,Guid ownerId,JsonElement body) => {
            Check.Require(Resources.Links.TryGetValue(relation,out var link),404,"not_found");
            var state=Security.State(ctx); await Security.Authorize(ctx,link!.Permission); var tenant=state.Tenant(ctx,link.OwnerResource);
            Check.Require(body.ValueKind == JsonValueKind.Object && body.EnumerateObject().Count()==1 && body.TryGetProperty("ids",out _));
            var ids=ParseLinkIds(body.GetProperty("ids"));
            await ReplaceLinks(db,link,relation,state,tenant,ownerId,ids);
            return Results.NoContent();
        });
    }
    private static async Task<IResult> Save(HttpContext ctx,AppDb db,string resource,Guid? ownerId,JsonElement body)
    {
        var r=Resources.Get(resource); var state=Security.State(ctx);
        var create=!ownerId.HasValue;
        Check.Require(!r.ReadOnly,403,"forbidden");
        Check.Require(body.ValueKind==JsonValueKind.Object);
        JsonElement? valuesBody=null; JsonElement? linksBody=null; JsonElement? taxConfigurations=null; PurchasingCoverage.Entry[]? coverage=null; long? expected=null; HashSet<Guid>? companyIds=null;
        var names=new HashSet<string>(StringComparer.Ordinal);
        foreach(var prop in body.EnumerateObject())
        {
            var name=Resources.ReadName(prop);
            Check.Require(names.Add(name) && name is "values" or "links" or "coverage" or "expectedVersion" or "companyIds" or "taxConfigurations");
            if(name=="taxConfigurations") {
                // Solo staging iniziale: il PUT rifiuta il campo anche se contiene un array vuoto.
                Enginia360.Modules.TaxManagement.CompanyTaxConfiguration.Require(resource=="companies" && create,"initial_create_only",field:"taxConfigurations");
                _=Enginia360.Modules.TaxManagement.CompanyTaxInput.Array(prop.Value,"taxConfigurations",20);
                taxConfigurations=prop.Value; continue;
            }
            if(name=="companyIds") {
                Check.Require(resource=="roles");
                companyIds=RoleCompanyEndpoints.Parse(prop.Value); continue;
            }
            if(name=="expectedVersion") {
                Check.Require(resource=="currencies" && ownerId.HasValue);
                expected=ParseVersion(prop.Value); continue;
            }
            if(name=="coverage") {
                Check.Require(resource=="purchasing-organizations");
                coverage=PurchasingCoverage.Parse(prop.Value); continue;
            }
            Check.Require(prop.Value.ValueKind==JsonValueKind.Object);
            if(name=="values") valuesBody=prop.Value; else linksBody=prop.Value;
        }
        Check.Require(ownerId.HasValue || valuesBody.HasValue);
        var links=new Dictionary<string,HashSet<Guid>>(StringComparer.Ordinal);
        if(linksBody.HasValue) foreach(var prop in linksBody.Value.EnumerateObject())
        {
            var name=Resources.ReadName(prop);
            Check.Require(!links.ContainsKey(name) && Resources.Links.TryGetValue(name,out var relation) && relation.OwnerResource==resource);
            links.Add(name,ParseLinkIds(prop.Value));
        }
        Check.Require(valuesBody.HasValue || links.Count>0 || coverage!=null || companyIds!=null);
        // Tutti i gate precedono letture/scritture; l'identità resta quella fresca sotto lock middleware.
        if(valuesBody.HasValue) await Security.AuthorizeResource(ctx,r,ownerId.HasValue ? "update" : "create");
        foreach(var name in links.Keys) await Security.Authorize(ctx,Resources.Links[name].Permission);
        if(coverage!=null) await Security.Authorize(ctx,PurchasingCoverage.Permission);
        if(companyIds!=null) await Security.Authorize(ctx,"roles.assign_companies");
        var tenant=state.Tenant(ctx,resource);
        var values=valuesBody.HasValue ? Resources.Validate(r,valuesBody.Value,!ownerId.HasValue) : null;
        if(resource=="roles") {
            // Anche comandi senza anagrafica devono identificare un ruolo del tenant.
            // Tutti i target sono verificati prima di creare/aggiornare il ruolo o i grant:
            // l'autorità fresca non può essere ampliata dalle scritture di questo comando.
            if(ownerId.HasValue) await Resources.EnsureRow(db,r,ownerId.Value,tenant);
            foreach(var (name,ids) in links)
                foreach(var id in ids) Check.Require(await Resources.Row(db,Resources.Get(Resources.Links[name].TargetResource),id,tenant)!=null);
            if(companyIds!=null) await RoleCompanyEndpoints.Validate(db,tenant!.Value,companyIds);
        }
        JsonElement? after=null;
        if(!ownerId.HasValue)
        {
            after=await Create(db,r,state,tenant,values!);
            ownerId=after.Value.GetProperty("id").GetGuid();
            if(taxConfigurations.HasValue)
                await Enginia360.Modules.TaxManagement.CompanyTaxApplication.AssignInitial(ctx,db,tenant!.Value,ownerId.Value,taxConfigurations.Value);
        }
        else if(values != null) after=await Update(db,r,state,tenant,ownerId.Value,values,expected);
        foreach(var (name,ids) in links) await ReplaceLinks(db,Resources.Links[name],name,state,tenant,ownerId.Value,ids);
        if(coverage!=null) await PurchasingCoverage.Replace(db,state,tenant!.Value,ownerId.Value,coverage);
        if(companyIds!=null) await RoleCompanyEndpoints.Replace(db,state,tenant!.Value,ownerId.Value,companyIds);
        return after.HasValue ? Results.Json(after,statusCode:create ? 201 : 200)
            : Results.Ok(new {id=ownerId.Value});
    }
    private static long ParseVersion(JsonElement value)
    {
        Check.Require(value.ValueKind==JsonValueKind.Number && value.TryGetInt64(out var v) && v is >= 1 and <= 9007199254740991);
        return value.GetInt64();
    }
    private static (JsonElement Values,long? Expected) CurrencyValues(Resource r,JsonElement body)
    {
        if(r.Key!="currencies") return (body,null);
        Check.Require(body.ValueKind==JsonValueKind.Object);
        var values=new Dictionary<string,JsonElement>(StringComparer.Ordinal); long? expected=null;
        var seen=new HashSet<string>(StringComparer.Ordinal);
        foreach(var prop in body.EnumerateObject()) {
            var name=Resources.ReadName(prop); Check.Require(seen.Add(name));
            if(name=="expectedVersion") expected=ParseVersion(prop.Value); else values.Add(name,prop.Value);
        }
        return (JsonSerializer.SerializeToElement(values),expected);
    }
    private static HashSet<Guid> ParseLinkIds(JsonElement list)
    {
        Check.Require(list.ValueKind==JsonValueKind.Array && list.GetArrayLength()<=500);
        var ids=new HashSet<Guid>();
        foreach(var v in list.EnumerateArray()) {Check.Require(Guid.TryParse(Resources.ReadString(v),out var id) && id != Guid.Empty && ids.Add(id));}
        return ids;
    }
    private static async Task<JsonElement> Create(AppDb db,Resource r,IdentityState state,Guid? tenant,Dictionary<string,object?> values)
    {
        var resource=r.Key;
        await Resources.ValidateReferences(db,r,values,tenant);
        var id=Guid.NewGuid();
        var fields=values.Keys.ToList();
        await using var cmd=await db.Command("SELECT 1");
        AddValues(cmd,r,values);
        cmd.Parameters.AddWithValue("id",id);
        if(resource != "tenants" && !Resources.IsGlobalMaster(resource)) {fields.Add("tenant_id"); cmd.Parameters.AddWithValue("tenant_id",tenant!.Value);}
        fields.Add("id");
        cmd.CommandText=$"INSERT INTO {SqlNames.Table(r.Table)} ({string.Join(',',fields)}) VALUES ({string.Join(',',fields.Select(x => "@"+x))})";
        await cmd.ExecuteNonQueryAsync();
        if(resource == "tenants") {
            await PermissionCatalog.Seed(db,id);
            await Enginia360.Modules.Catalog.CatalogSeed.Seed(db,id,state.User.Id);
        }
        var after=await Resources.Row(db,r,id,tenant);
        var details=AuditDetails(r,AuditActor(state.User),null,after);
        if(resource=="tenants") details.Add("permissionCatalog",PermissionCatalog.Codes);
        await db.Audit(state.User.Id,tenant,"create",resource,id,details);
        return after!.Value;
    }
    private static async Task<JsonElement> Update(AppDb db,Resource r,IdentityState state,Guid? tenant,Guid id,Dictionary<string,object?> values,long? expected=null)
    {
        var resource=r.Key;
        if(resource=="currencies") {
            var current=await db.Scalar("SELECT version FROM foundation.currency WHERE id=@id FOR UPDATE",("id",id));
            Check.Require(current!=null,404,"not_found");
            var version=(long)current!;
            Check.Require(!expected.HasValue || version==expected.Value,409,"version_conflict");
            Check.Require(version < 9007199254740991,409,"version_exhausted");
        }
        var actor=AuditActor(state.User);
        var before=await Resources.Row(db,r,id,tenant);
        Check.Require(before.HasValue,404,"not_found");
        await Resources.ValidateReferences(db,r,values,tenant);
        if(resource == "countries" && values.ContainsKey("iso_code"))
            GeographyCatalog.ValidateCountryIdentity(values,before!.Value,(bool)(await db.Scalar("SELECT EXISTS(SELECT 1 FROM foundation.city WHERE country_id=@id)",("id",id)))!);
        var revoke=resource == "users" && (values.ContainsKey("username") || values.ContainsKey("is_enabled"))
            ? ",security_stamp=gen_random_uuid()" : "";
        await using var cmd=await db.Command($"UPDATE {SqlNames.Table(r.Table)} SET {string.Join(',',values.Keys.Select(f => f+"=@"+f))}{revoke} WHERE id=@id AND {Resources.Scope(r)}",("id",id),("tenant",tenant));
        AddValues(cmd,r,values); Check.Require(await cmd.ExecuteNonQueryAsync()==1,404,"not_found");
        // La stessa identità può essere già tracciata dal middleware: riallineare tutti i valori.
        if(resource == "users")
            foreach(var entry in db.ChangeTracker.Entries<User>().Where(e => e.Entity.Id==id).ToArray())
                await entry.ReloadAsync();
        var after=await Resources.Row(db,r,id,tenant);
        await db.Audit(state.User.Id,tenant,"update",resource,id,AuditDetails(r,actor,before,after));
        return after!.Value;
    }
    // Mantiene il formato completo dei produttori con snapshot già esistenti.
    private static bool HasSnapshots(string resource) => Resources.IsGlobalMaster(resource) || resource is "sites" or "roles" or "groups" or "sales-organizations" or "purchasing-organizations";

    private static object AuditActor(User user) => new { firstName=user.FirstName, lastName=user.LastName };

    private static Dictionary<string,object?> AuditDetails(Resource resource,object actor,JsonElement? before,JsonElement? after)
    {
        var row=(after ?? before)!.Value;
        string? Text(string key) => row.TryGetProperty(key,out var value) ? value.GetString() : null;
        var code=Text("code") ?? Text("iso_code") ?? Text("postal_code");
        var name=Text("name");
        if(resource.Key=="users")
        {
            code=Text("username");
            name=$"{Text("first_name")} {Text("last_name")}";
        }

        var details=new Dictionary<string,object?> { ["actor"]=actor, ["record"]=new {code,name} };
        if(HasSnapshots(resource.Key))
        {
            details.Add("before",before);
            details.Add("after",after);
            return details;
        }

        // Per i nuovi produttori, usa solo i campi di business ammessi e i valori persistiti.
        var oldValues=before.HasValue ? new Dictionary<string,JsonElement>() : null;
        var newValues=after.HasValue ? new Dictionary<string,JsonElement>() : null;
        foreach(var field in resource.Fields)
        {
            var oldValue=before?.GetProperty(field.Name);
            var newValue=after?.GetProperty(field.Name);
            if(oldValue.HasValue && newValue.HasValue && JsonElement.DeepEquals(oldValue.Value,newValue.Value)) continue;
            if(oldValue.HasValue) oldValues!.Add(field.Name,oldValue.Value);
            if(newValue.HasValue) newValues!.Add(field.Name,newValue.Value);
        }
        details.Add("before",oldValues);
        details.Add("after",newValues);
        return details;
    }
    private static async Task ReplaceLinks(AppDb db,Relation link,string relation,IdentityState state,Guid? tenant,Guid ownerId,HashSet<Guid> ids)
    {
        await Resources.EnsureRow(db,Resources.Get(link.OwnerResource),ownerId,tenant);
        foreach(var id in ids) Check.Require(await Resources.Row(db,Resources.Get(link.TargetResource),id,tenant) != null);
        var beforeIds=await LinkIds(db,link,ownerId,tenant);
        await db.Execute($"DELETE FROM {SqlNames.Table(link.Table)} WHERE tenant_id=@tenant AND {link.OwnerColumn}=@id",("tenant",tenant),("id",ownerId));
        foreach(var id in ids) await db.Execute($"INSERT INTO {SqlNames.Table(link.Table)}(tenant_id,{link.OwnerColumn},{link.TargetColumn}) VALUES (@tenant,@owner,@id)",("tenant",tenant),("owner",ownerId),("id",id));
        await db.Audit(state.User.Id,tenant,"replace_links",relation,ownerId,new {beforeIds,afterIds=ids.Order().ToArray()});
    }
    private static async Task<Guid[]> LinkIds(AppDb db,Relation link,Guid owner,Guid? tenant,bool visibleOnly=false)
    {
        var visible=visibleOnly ? $" AND {link.TargetColumn} IN (SELECT id FROM {SqlNames.Table(Resources.Get(link.TargetResource).Table)} WHERE {Resources.Scope(Resources.Get(link.TargetResource))})" : "";
        await using var cmd=await db.Command($"SELECT {link.TargetColumn} FROM {SqlNames.Table(link.Table)} WHERE tenant_id=@tenant AND {link.OwnerColumn}=@id{visible} ORDER BY {link.TargetColumn}",("tenant",tenant),("id",owner));
        await using var reader=await cmd.ExecuteReaderAsync(); var ids=new List<Guid>();
        while(await reader.ReadAsync()) ids.Add(reader.GetGuid(0));
        return ids.ToArray();
    }
    private static int ParseInt(HttpContext ctx,string key,int fallback,int min,int max)
    {
        var text=ctx.Request.Query[key].ToString(); if(text.Length==0) return fallback;
        Check.Require(int.TryParse(text,out var result) && result>=min && result<=max); return result;
    }
    private static void AddValues(NpgsqlCommand cmd,Resource r,Dictionary<string,object?> values)
    {
        foreach(var (key,value) in values)
        {
            var type=r.Fields.Single(f => f.Name==key).Type;
            cmd.Parameters.Add(new NpgsqlParameter(key,type switch { "multiselect" => NpgsqlDbType.Array | NpgsqlDbType.Text,"date" => NpgsqlDbType.Date,"integer" => NpgsqlDbType.Integer,"boolean" => NpgsqlDbType.Boolean,"reference" => NpgsqlDbType.Uuid,"json" => NpgsqlDbType.Jsonb,_ => NpgsqlDbType.Text }) {Value=value ?? DBNull.Value});
        }
    }
}
