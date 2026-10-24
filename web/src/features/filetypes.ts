// The file-type groups the Exclude filters offer (copy, sync, download),
// kept in the settings as the old UI kept them: "settings/file_types_<group>"
// a comma-separated list of extensions (folder names for coding_folders),
// "settings/file_types_custom_groups" the groups a person added, each in
// "settings/file_types_custom_<name>". No DOM here.

type Settings = Readonly<Record<string, string>>;

/** The built-in groups, with their labels and default lists. */
export const groups: readonly (readonly [string, string])[] = [
	["video", "Video"],
	["audio", "Audio"],
	["pictures", "Pictures"],
	["documents", "Documents"],
	["disk_images", "Disk images"],
	["archives", "Archives"],
	["coding", "Coding"],
	["coding_folders", "Coding folders"],
];

export const defaults: Readonly<Record<string, string>> = {
	video: "mp4,mkv,avi,mov,webm,m4v,mpg,mpeg,wmv,flv,3gp",
	audio: "mp3,flac,wav,aac,ogg,m4a,wma,opus,ape",
	pictures: "jpg,jpeg,png,gif,bmp,webp,svg,tiff,tif,heic,raw,ico",
	documents: "pdf,doc,docx,xls,xlsx,ppt,pptx,odt,ods,odp,txt,rtf,md,epub,mobi",
	disk_images: "iso,img,vhd,vhdx,vmdk,qcow2,qcow,vdi,dmg,bin,cue,nrg,toast,wim,udf",
	archives: "zip,7z,rar,tar,gz,bz2,xz,tgz,tbz2,txz,lz,lzma,zst,cab,arj,ace,lzh,z,sit",
	coding: "js,mjs,cjs,ts,jsx,tsx,py,pyi,go,rs,c,h,cpp,cc,cxx,hpp,hh,java,kt,kts,swift,rb,php,cs,m,mm,sh,bash,zsh,fish,sql,html,htm,css,scss,sass,less,json,jsonc,yaml,yml,xml,toml,ini,lua,pl,r,scala,clj,cljs,ex,exs,elm,dart,vue,svelte,asm,s,ipynb,proto",
	coding_folders: "node_modules,target,dist,build,out,bin,obj,.venv,venv,env,__pycache__,.pytest_cache,.mypy_cache,.tox,.cache,.gradle,.idea,.vscode,Pods,DerivedData,bower_components,.next,.nuxt,.parcel-cache,.turbo,vendor,deps,_build,coverage,.nyc_output,.terraform,cmake-build-debug,cmake-build-release",
};

/** The settings' keys. */
export const customGroupsKey = "settings/file_types_custom_groups";
export const doubleClickKey = "settings/double_click_opens_file";

/** key is the setting holding a group's list, built-in or custom. */
export function key(group: string): string {
	return group in defaults ? `settings/file_types_${group}` : `settings/file_types_custom_${group}`;
}

/** list is a group's list as kept, or its default. */
export function list(settings: Settings, group: string): string {
	return settings[key(group)] || defaults[group] || "";
}

/** extensions are a group's entries, trimmed, lower-cased, without a leading dot. */
export function extensions(settings: Settings, group: string): string[] {
	return list(settings, group)
		.split(",")
		.map((item) => item.trim().replace(/^\./, "").toLowerCase())
		.filter(Boolean);
}

/** globs are a group's excludes: "*.ext" for each extension, the names themselves for coding_folders. */
export function globs(settings: Settings, group: string): string[] {
	if (group === "coding_folders") {
		return list(settings, group).split(",").map((item) => item.trim()).filter(Boolean);
	}
	return extensions(settings, group).map((ext) => "*." + ext);
}

/** customGroups are the groups a person added. */
export function customGroups(settings: Settings): string[] {
	return (settings[customGroupsKey] || "").split(",").map((item) => item.trim()).filter(Boolean);
}

/** validGroupName tells whether a name can be a custom group's: lowercase letters, digits, _ and -, not a built-in. */
export function validGroupName(name: string): boolean {
	return /^[a-z0-9][a-z0-9_-]*$/.test(name) && !(name in defaults);
}

/** groupLabel is a group's name as shown: "Fonts" for "fonts". */
export function groupLabel(name: string): string {
	const builtIn = groups.find(([group]) => group === name);
	return builtIn ? builtIn[1] : name.charAt(0).toUpperCase() + name.slice(1);
}

/** splitPatterns reads the custom excludes typed: "*.iso, *.tmp, build". */
export function splitPatterns(text: string): string[] {
	return text.split(",").map((item) => item.trim()).filter(Boolean);
}
