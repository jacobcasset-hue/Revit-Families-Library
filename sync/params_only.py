# Values-only re-read of family type parameters (backfill for the blank-values bug, 2026-12-08).
# Run through execute_revit_code with globals: doc, LIST (path to json list of {id, realPath}), OUT_DIR, START, END
import json, os, traceback, System
import Autodesk.Revit.DB as DB
app = doc.Application
FT_TO_MM = 304.8
LOGP = os.path.join(OUT_DIR, "_params_progress.log")


def log(msg):
    with open(LOGP, "a") as f:
        f.write(msg + "\n")


def safe_u(v):
    if v is None:
        return u""
    if isinstance(v, unicode):
        s = v
    elif isinstance(v, str):
        try:
            s = v.decode('utf-8')
        except Exception:
            s = v.decode('latin-1')
    else:
        s = unicode(v)
    s = s.replace(u'°', u'deg').replace(u'®', u'(R)').replace(u'’', u"'")
    return u''.join(ch if ord(ch) < 128 else u'?' for ch in s)


def param_value_str(p, ftype, document=None):
    if ftype is None:
        return u""
    try:
        if not ftype.HasValue(p):
            return u""
        st = p.StorageType
        if st == DB.StorageType.String:
            return safe_u(ftype.AsString(p))
        try:
            disp = ftype.AsValueString(p)
            if disp:
                return safe_u(disp)
        except Exception:
            pass
        if st == DB.StorageType.Double:
            v = ftype.AsDouble(p)
            return safe_u(round(v * FT_TO_MM, 1)) if v is not None else u""
        if st == DB.StorageType.Integer:
            v = ftype.AsInteger(p)
            return safe_u(v) if v is not None else u""
        if st == DB.StorageType.ElementId:
            eid = ftype.AsElementId(p)
            if eid is not None and document is not None and eid != DB.ElementId.InvalidElementId:
                e = document.GetElement(eid)
                if e is not None:
                    try:
                        return safe_u(e.Name)
                    except Exception:
                        pass
            return u""
        return u""
    except Exception:
        return u""


entries = json.loads(System.IO.File.ReadAllText(LIST, System.Text.Encoding.UTF8))[START:END]
log("=== params batch %d:%d (%d) ===" % (START, END, len(entries)))
for ent in entries:
    fid = ent["id"]
    out_path = os.path.join(OUT_DIR, "params_%s.json" % fid)
    if os.path.exists(out_path):
        continue
    fd = None
    try:
        rp = ent["realPath"]
        if isinstance(rp, str) and not isinstance(rp, unicode):
            rp = rp.decode("utf-8")
        fd = app.OpenDocumentFile(rp)
        fm = fd.FamilyManager
        defs = [p for p in fm.Parameters if not p.IsInstance]
        types = []
        ftypes = list(fm.Types) or [None]
        for ft in ftypes:
            use = ft if ft is not None else fm.CurrentType
            types.append({"name": safe_u(ft.Name) if ft is not None else u"Default",
                          "params": [[safe_u(p.Definition.Name), param_value_str(p, use, fd)] for p in defs]})
        with open(out_path, "w") as f:
            json.dump({"id": fid, "types": types}, f)
        filled = sum(1 for t in types for q in t["params"] if q[1] != u"")
        log("%s OK types=%d filled=%d" % (fid, len(types), filled))
    except Exception as ex:
        log("%s FAIL %s" % (fid, str(ex)[:150]))
    finally:
        if fd is not None:
            try:
                fd.Close(False)
            except Exception:
                pass
log("=== params batch done %d:%d ===" % (START, END))
print("DONE %d:%d" % (START, END))
