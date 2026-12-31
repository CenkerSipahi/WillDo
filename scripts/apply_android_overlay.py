#!/usr/bin/env python3
"""Apply WillDo's native Android overlay to a Tauri-generated Android project.

Idempotently copies Kotlin sources and XML resources, and patches
AndroidManifest.xml with Share Sheet, Quick Settings Tile, Home Screen Widget,
and optional hardware permissions/features. Uses Python stdlib only.
"""

from __future__ import annotations

import argparse
import re
import shutil
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PACKAGE_NAME = "io.github.willdo.desktop"
PACKAGE_REL = Path(*PACKAGE_NAME.split("."))
ANDROID_NS = "http://schemas.android.com/apk/res/android"
A_PREFIX = f"{{{ANDROID_NS}}}"

REQUIRED_PERMISSIONS = (
    "android.permission.CAMERA",
    "android.permission.RECORD_AUDIO",
    "android.permission.VIBRATE",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.REQUEST_INSTALL_PACKAGES",
)

OPTIONAL_FEATURES = (
    "android.hardware.camera",
    "android.hardware.microphone",
)

TILE_SERVICE_NAME = ".WillDoQuickTileService"
WIDGET_PROVIDER_NAME = ".WillDoWidgetProvider"
UPDATE_PROVIDER_NAME = ".WillDoUpdateFileProvider"
UPDATE_PROVIDER_AUTHORITY = "${applicationId}.willdo.updateprovider"
FILE_PROVIDER_PATHS_META = "android.support.FILE_PROVIDER_PATHS"
FILE_PROVIDER_PATHS_RESOURCE = "@xml/willdo_file_paths"


def attr(name: str) -> str:
    return f"{A_PREFIX}{name}"


def register_xml_namespaces(xml_path: Path) -> None:
    raw = xml_path.read_text(encoding="utf-8")
    ET.register_namespace("android", ANDROID_NS)
    for prefix, uri in re.findall(r'xmlns:([A-Za-z0-9_]+)="([^"]+)"', raw):
        if prefix != "android":
            ET.register_namespace(prefix, uri)


def resolve_kotlin_target_dir(main_dir: Path) -> Path:
    java_candidate = main_dir / "java" / PACKAGE_REL
    kotlin_candidate = main_dir / "kotlin" / PACKAGE_REL
    if (java_candidate / "MainActivity.kt").exists():
        return java_candidate
    if (kotlin_candidate / "MainActivity.kt").exists():
        return kotlin_candidate
    if (main_dir / "java").exists():
        return java_candidate
    if (main_dir / "kotlin").exists():
        return kotlin_candidate
    return java_candidate


def extract_tauri_activity_import(existing_main_kt: Path) -> str | None:
    if not existing_main_kt.exists():
        return None
    text = existing_main_kt.read_text(encoding="utf-8")
    match = re.search(r"^\s*(import\s+[A-Za-z0-9_.]+\.TauriActivity)\s*$", text, re.MULTILINE)
    return match.group(1).strip() if match else None


def copy_kotlin_sources(overlay_dir: Path, main_dir: Path) -> list[str]:
    src_kotlin_dir = overlay_dir / "kotlin" / PACKAGE_REL
    if not src_kotlin_dir.is_dir():
        raise FileNotFoundError(f"Overlay Kotlin directory not found: {src_kotlin_dir}")

    target_dir = resolve_kotlin_target_dir(main_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    preserved_import = extract_tauri_activity_import(target_dir / "MainActivity.kt")

    copied: list[str] = []
    for src_file in sorted(src_kotlin_dir.glob("*.kt")):
        dest_file = target_dir / src_file.name
        if src_file.name == "MainActivity.kt" and preserved_import:
            content = src_file.read_text(encoding="utf-8")
            if preserved_import not in content:
                content = content.replace(
                    f"package {PACKAGE_NAME}\n",
                    f"package {PACKAGE_NAME}\n\n{preserved_import}\n",
                    1,
                )
            dest_file.write_text(content, encoding="utf-8")
        else:
            shutil.copy2(src_file, dest_file)
        copied.append(str(dest_file.relative_to(main_dir.parents[2])))
    return copied


def copy_resources(overlay_dir: Path, main_dir: Path) -> list[str]:
    src_res_dir = overlay_dir / "res"
    if not src_res_dir.is_dir():
        raise FileNotFoundError(f"Overlay res directory not found: {src_res_dir}")

    dest_res_dir = main_dir / "res"
    copied: list[str] = []
    for src_file in sorted(p for p in src_res_dir.rglob("*") if p.is_file()):
        rel = src_file.relative_to(src_res_dir)
        dest_file = dest_res_dir / rel
        dest_file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_file, dest_file)
        copied.append(str(dest_file.relative_to(main_dir.parents[2])))
    return copied


def matches_component_name(existing: str | None, short_name: str) -> bool:
    if not existing:
        return False
    fqcn = f"{PACKAGE_NAME}{short_name}"
    return existing == short_name or existing == fqcn


def find_main_activity(application: ET.Element) -> ET.Element | None:
    for activity in application.findall("activity"):
        name = activity.get(attr("name")) or ""
        if name in (".MainActivity", f"{PACKAGE_NAME}.MainActivity") or name.endswith(".MainActivity"):
            return activity
    return None


def has_send_text_filter(activity: ET.Element) -> bool:
    for filt in activity.findall("intent-filter"):
        actions = {el.get(attr("name")) for el in filt.findall("action")}
        categories = {el.get(attr("name")) for el in filt.findall("category")}
        mimes = {el.get(attr("mimeType")) for el in filt.findall("data")}
        if (
            "android.intent.action.SEND" in actions
            and "android.intent.category.DEFAULT" in categories
            and "text/plain" in mimes
        ):
            return True
    return False


def ensure_send_text_filter(activity: ET.Element) -> bool:
    if has_send_text_filter(activity):
        return False
    filt = ET.SubElement(activity, "intent-filter")
    ET.SubElement(filt, "action", {attr("name"): "android.intent.action.SEND"})
    ET.SubElement(filt, "category", {attr("name"): "android.intent.category.DEFAULT"})
    ET.SubElement(filt, "data", {attr("mimeType"): "text/plain"})
    return True


def ensure_manifest_entries(manifest_path: Path) -> list[str]:
    if not manifest_path.is_file():
        raise FileNotFoundError(f"AndroidManifest.xml not found: {manifest_path}")

    register_xml_namespaces(manifest_path)
    tree = ET.parse(manifest_path)
    root = tree.getroot()
    changes: list[str] = []

    existing_perms = {el.get(attr("name")) for el in root.findall("uses-permission")}
    for perm in REQUIRED_PERMISSIONS:
        if perm not in existing_perms:
            el = ET.Element("uses-permission", {attr("name"): perm})
            root.insert(0, el)
            existing_perms.add(perm)
            changes.append(f"permission:{perm}")

    existing_features = {el.get(attr("name")): el for el in root.findall("uses-feature")}
    for feat in OPTIONAL_FEATURES:
        if feat in existing_features:
            if existing_features[feat].get(attr("required")) != "false":
                existing_features[feat].set(attr("required"), "false")
                changes.append(f"feature-updated:{feat}")
        else:
            el = ET.Element(
                "uses-feature",
                {
                    attr("name"): feat,
                    attr("required"): "false",
                },
            )
            root.insert(0, el)
            existing_features[feat] = el
            changes.append(f"feature:{feat}")

    application = root.find("application")
    if application is None:
        raise RuntimeError(f"Missing <application> element in {manifest_path}")

    main_activity = find_main_activity(application)
    if main_activity is None:
        raise RuntimeError(f"Could not find MainActivity in {manifest_path}")

    current_launch_mode = main_activity.get(attr("launchMode"))
    if current_launch_mode not in ("singleTop", "singleTask"):
        main_activity.set(attr("launchMode"), "singleTop")
        changes.append("activity:launchMode=singleTop")

    if ensure_send_text_filter(main_activity):
        changes.append("activity:ACTION_SEND(text/plain)")

    tile_service = next(
        (
            el
            for el in application.findall("service")
            if matches_component_name(el.get(attr("name")), TILE_SERVICE_NAME)
        ),
        None,
    )
    if tile_service is None:
        tile_service = ET.SubElement(
            application,
            "service",
            {
                attr("name"): TILE_SERVICE_NAME,
                attr("exported"): "true",
                attr("icon"): "@drawable/ic_quick_tile",
                attr("label"): "@string/willdo_quick_tile_label",
                attr("permission"): "android.permission.BIND_QUICK_SETTINGS_TILE",
            },
        )
        filt = ET.SubElement(tile_service, "intent-filter")
        ET.SubElement(
            filt,
            "action",
            {attr("name"): "android.service.quicksettings.action.QS_TILE"},
        )
        changes.append(f"service:{TILE_SERVICE_NAME}")
    else:
        if tile_service.get(attr("permission")) != "android.permission.BIND_QUICK_SETTINGS_TILE":
            tile_service.set(attr("permission"), "android.permission.BIND_QUICK_SETTINGS_TILE")
            changes.append(f"service-perm:{TILE_SERVICE_NAME}")
        if tile_service.get(attr("exported")) != "true":
            tile_service.set(attr("exported"), "true")
            changes.append(f"service-exported:{TILE_SERVICE_NAME}")
        existing_qs = any(
            el.get(attr("name")) == "android.service.quicksettings.action.QS_TILE"
            for filt in tile_service.findall("intent-filter")
            for el in filt.findall("action")
        )
        if not existing_qs:
            filt = ET.SubElement(tile_service, "intent-filter")
            ET.SubElement(
                filt,
                "action",
                {attr("name"): "android.service.quicksettings.action.QS_TILE"},
            )
            changes.append(f"service-filter:{TILE_SERVICE_NAME}")

    widget_receiver = next(
        (
            el
            for el in application.findall("receiver")
            if matches_component_name(el.get(attr("name")), WIDGET_PROVIDER_NAME)
        ),
        None,
    )
    if widget_receiver is None:
        widget_receiver = ET.SubElement(
            application,
            "receiver",
            {
                attr("name"): WIDGET_PROVIDER_NAME,
                attr("exported"): "true",
                attr("label"): "@string/willdo_widget_label",
            },
        )
        filt = ET.SubElement(widget_receiver, "intent-filter")
        ET.SubElement(
            filt,
            "action",
            {attr("name"): "android.appwidget.action.APPWIDGET_UPDATE"},
        )
        ET.SubElement(
            widget_receiver,
            "meta-data",
            {
                attr("name"): "android.appwidget.provider",
                attr("resource"): "@xml/willdo_widget_info",
            },
        )
        changes.append(f"receiver:{WIDGET_PROVIDER_NAME}")
    else:
        existing_update = any(
            el.get(attr("name")) == "android.appwidget.action.APPWIDGET_UPDATE"
            for filt in widget_receiver.findall("intent-filter")
            for el in filt.findall("action")
        )
        if not existing_update:
            filt = ET.SubElement(widget_receiver, "intent-filter")
            ET.SubElement(
                filt,
                "action",
                {attr("name"): "android.appwidget.action.APPWIDGET_UPDATE"},
            )
            changes.append(f"receiver-filter:{WIDGET_PROVIDER_NAME}")
        existing_meta = any(
            el.get(attr("name")) == "android.appwidget.provider"
            for el in widget_receiver.findall("meta-data")
        )
        if not existing_meta:
            ET.SubElement(
                widget_receiver,
                "meta-data",
                {
                    attr("name"): "android.appwidget.provider",
                    attr("resource"): "@xml/willdo_widget_info",
                },
            )
            changes.append(f"receiver-meta:{WIDGET_PROVIDER_NAME}")

    update_provider = next(
        (
            el
            for el in application.findall("provider")
            if matches_component_name(el.get(attr("name")), UPDATE_PROVIDER_NAME)
        ),
        None,
    )
    if update_provider is None:
        update_provider = ET.SubElement(
            application,
            "provider",
            {
                attr("name"): UPDATE_PROVIDER_NAME,
                attr("authorities"): UPDATE_PROVIDER_AUTHORITY,
                attr("exported"): "false",
                attr("grantUriPermissions"): "true",
            },
        )
        ET.SubElement(
            update_provider,
            "meta-data",
            {
                attr("name"): FILE_PROVIDER_PATHS_META,
                attr("resource"): FILE_PROVIDER_PATHS_RESOURCE,
            },
        )
        changes.append(f"provider:{UPDATE_PROVIDER_NAME}")
    else:
        if update_provider.get(attr("authorities")) != UPDATE_PROVIDER_AUTHORITY:
            update_provider.set(attr("authorities"), UPDATE_PROVIDER_AUTHORITY)
            changes.append(f"provider-authorities:{UPDATE_PROVIDER_NAME}")
        if update_provider.get(attr("exported")) != "false":
            update_provider.set(attr("exported"), "false")
            changes.append(f"provider-exported:{UPDATE_PROVIDER_NAME}")
        if update_provider.get(attr("grantUriPermissions")) != "true":
            update_provider.set(attr("grantUriPermissions"), "true")
            changes.append(f"provider-grant:{UPDATE_PROVIDER_NAME}")
        paths_meta = next(
            (
                el
                for el in update_provider.findall("meta-data")
                if el.get(attr("name")) == FILE_PROVIDER_PATHS_META
            ),
            None,
        )
        if paths_meta is None:
            ET.SubElement(
                update_provider,
                "meta-data",
                {
                    attr("name"): FILE_PROVIDER_PATHS_META,
                    attr("resource"): FILE_PROVIDER_PATHS_RESOURCE,
                },
            )
            changes.append(f"provider-meta:{UPDATE_PROVIDER_NAME}")
        elif paths_meta.get(attr("resource")) != FILE_PROVIDER_PATHS_RESOURCE:
            paths_meta.set(attr("resource"), FILE_PROVIDER_PATHS_RESOURCE)
            changes.append(f"provider-meta-resource:{UPDATE_PROVIDER_NAME}")

    if not changes:
        return changes

    if hasattr(ET, "indent"):
        ET.indent(tree, space="    ")
    tree.write(manifest_path, encoding="utf-8", xml_declaration=True)
    return changes


def main() -> int:
    repo_root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description="Apply WillDo Android native overlay.")
    parser.add_argument(
        "--overlay-dir",
        type=Path,
        default=repo_root / "src-tauri" / "android-overlay",
        help="Path to android-overlay source directory.",
    )
    parser.add_argument(
        "--android-dir",
        type=Path,
        default=repo_root / "src-tauri" / "gen" / "android",
        help="Path to Tauri-generated Android project directory.",
    )
    args = parser.parse_args()

    overlay_dir = args.overlay_dir.resolve()
    android_dir = args.android_dir.resolve()
    main_dir = android_dir / "app" / "src" / "main"
    manifest_path = main_dir / "AndroidManifest.xml"

    copied_kt = copy_kotlin_sources(overlay_dir, main_dir)
    copied_res = copy_resources(overlay_dir, main_dir)
    manifest_changes = ensure_manifest_entries(manifest_path)

    print("Applied WillDo Android overlay:")
    print(f"  Kotlin files copied: {len(copied_kt)}")
    for item in copied_kt:
        print(f"    - {item}")
    print(f"  Resource files copied: {len(copied_res)}")
    for item in copied_res:
        print(f"    - {item}")
    if manifest_changes:
        print(f"  AndroidManifest.xml updated ({len(manifest_changes)} change(s)):")
        for item in manifest_changes:
            print(f"    - {item}")
    else:
        print("  AndroidManifest.xml already up to date (0 changes).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
