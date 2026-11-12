"""
# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.

Miku Guardian in VsCode
              39       39
             ┏┓       ┏┓
            ┏┛┻━━━━━━━┛┻┓
        ♪━━━┫   ◕   ◕   ┣━━━♪
            ┃     ▽     ┃
            ┃  ネギ ミク ┃
            ┗━┓       ┏━┛
              ┃       ┗━━━━━┓
              ┃  Sing Code  ┣━┓
              ┃  Kill BUGs  ┏━┛
              ┃  Build OK   ┃
              ┗┓┓┏━━━━━━━┳┓┏┛
               ┃┫┫       ┃┫┫
               ┗┻┛       ┗┻┛

        ♪ Miku Miku ni shite ageru ♪
"""
"""Active Directory, access-group, and managed-user endpoints."""

from typing_extensions import Annotated

from fastapi import APIRouter, HTTPException, Query, Request

from ... import audit, config_store
from ...models import (
    AdApiConfig,
    AdUserProfile,
    GroupCreateRequest,
    GroupResponse,
    GroupUpdateRequest,
    UserCreateRequest,
    UserResponse,
    UserUpdateRequest,
)
from ..audit_context import set_audit_target
from ..dependencies import require_local_admin
from ..tags import AD_CONFIG, GROUPS, USERS


router = APIRouter()


def _canonical_group_sites(all_sites: bool, sites: list[str]) -> list[str]:
    if all_sites:
        return []
    configured_sites = config_store.load_all_configs()
    canonical_by_key = {site.casefold(): site for site in configured_sites}
    requested_keys = {site.strip().casefold() for site in sites if site.strip()}
    unknown = sorted(key for key in requested_keys if key not in canonical_by_key)
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown site(s): {', '.join(unknown)}")
    return [canonical_by_key[key] for key in sorted(requested_keys)]


@router.get(
    "/api/ad-config",
    response_model=AdApiConfig,
    summary="Get the Active Directory API configuration",
    tags=[AD_CONFIG],
)
def get_ad_config(request: Request) -> AdApiConfig:
    require_local_admin(request)
    set_audit_target(request, resource_type="config", file_path="configs/ad.json")
    return config_store.load_ad_config()


@router.put(
    "/api/ad-config",
    response_model=AdApiConfig,
    summary="Update the Active Directory API configuration",
    tags=[AD_CONFIG],
)
def update_ad_config(config: AdApiConfig, request: Request) -> AdApiConfig:
    require_local_admin(request)
    set_audit_target(request, resource_type="config", file_path="configs/ad.json")
    return config_store.save_ad_config(config)


@router.get("/api/groups", response_model=list[GroupResponse], summary="List access groups", tags=[GROUPS])
async def get_groups(request: Request) -> list[GroupResponse]:
    require_local_admin(request)
    return [GroupResponse(**group) for group in await audit.list_groups()]


@router.post(
    "/api/groups",
    response_model=GroupResponse,
    status_code=201,
    summary="Create an access group",
    tags=[GROUPS],
)
async def create_access_group(payload: GroupCreateRequest, request: Request) -> GroupResponse:
    require_local_admin(request)
    try:
        group = await audit.create_group(
            name=payload.name,
            all_sites=payload.all_sites,
            sites=_canonical_group_sites(payload.all_sites, payload.sites),
            allow_remote_access=payload.allow_remote_access,
            allow_file_access=payload.allow_file_access,
            allow_oss_access=payload.allow_oss_access,
            oss_read_only=payload.oss_read_only,
            read_only=payload.read_only,
            navigation_only=payload.navigation_only,
        )
    except audit.GroupAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return GroupResponse(**group)


@router.put(
    "/api/groups/{group_id}",
    response_model=GroupResponse,
    summary="Update an access group",
    tags=[GROUPS],
)
async def update_access_group(
    group_id: int,
    payload: GroupUpdateRequest,
    request: Request,
) -> GroupResponse:
    require_local_admin(request)
    try:
        group = await audit.update_group(
            group_id,
            name=payload.name,
            all_sites=payload.all_sites,
            sites=_canonical_group_sites(payload.all_sites, payload.sites),
            allow_remote_access=payload.allow_remote_access,
            allow_file_access=payload.allow_file_access,
            allow_oss_access=payload.allow_oss_access,
            oss_read_only=payload.oss_read_only,
            read_only=payload.read_only,
            navigation_only=payload.navigation_only,
        )
    except audit.GroupAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if group is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return GroupResponse(**group)


@router.delete("/api/groups/{group_id}", summary="Delete an access group", tags=[GROUPS])
async def delete_access_group(group_id: int, request: Request) -> dict[str, str]:
    require_local_admin(request)
    try:
        deleted = await audit.delete_group(group_id)
    except audit.GroupInUseError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Group not found.")
    return {"status": "deleted"}


@router.get("/api/users", response_model=list[UserResponse], summary="List managed users", tags=[USERS])
async def get_users(request: Request) -> list[UserResponse]:
    require_local_admin(request)
    return [UserResponse(**user) for user in await audit.list_users()]


@router.get(
    "/api/users/ad-profile",
    response_model=AdUserProfile,
    summary="Look up an Active Directory user",
    tags=[USERS],
)
async def get_user_ad_profile(
    request: Request,
    dc: Annotated[str, Query(min_length=1, max_length=128)],
    name: Annotated[str, Query(min_length=1, max_length=256)],
) -> AdUserProfile:
    require_local_admin(request)
    ad_domain = dc.strip()
    username = name.strip()
    if not ad_domain or not username:
        raise HTTPException(status_code=400, detail="AD domain and username are required.")
    if ad_domain.casefold() == audit.LOCAL_DOMAIN:
        raise HTTPException(status_code=400, detail="The local domain does not use Active Directory.")
    set_audit_target(
        request,
        resource_type="user",
        target_domain=ad_domain,
        target_username=username,
    )
    try:
        return AdUserProfile(**await audit.get_ad_user_profile(ad_domain, username))
    except audit.DirectoryUserNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except audit.AuthenticationServiceError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get(
    "/api/users/{user_id}",
    response_model=UserResponse,
    summary="Get one managed user",
    tags=[USERS],
)
async def get_managed_user(user_id: int, request: Request) -> UserResponse:
    require_local_admin(request)
    user = await audit.get_user(user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    set_audit_target(
        request,
        resource_type="user",
        target_user_id=user_id,
        target_domain=user["dc"],
        target_username=user["name"],
    )
    return UserResponse(**user)


@router.post(
    "/api/users",
    response_model=UserResponse,
    status_code=201,
    summary="Authorize an Active Directory user",
    tags=[USERS],
)
async def create_managed_user(payload: UserCreateRequest, request: Request) -> UserResponse:
    require_local_admin(request)
    ad_domain = payload.dc.strip()
    username = payload.name.strip()
    if not ad_domain or not username:
        raise HTTPException(status_code=400, detail="AD domain and username are required.")
    if ad_domain.casefold() == audit.LOCAL_DOMAIN:
        raise HTTPException(status_code=400, detail="The local domain is reserved for the bootstrap administrator.")
    set_audit_target(
        request,
        resource_type="user",
        target_domain=ad_domain,
        target_username=username,
    )
    try:
        profile = await audit.get_ad_user_profile(ad_domain, username)
        created = await audit.create_ad_user(profile, payload.is_dev, payload.group_ids)
        set_audit_target(
            request,
            target_user_id=created["id"],
            target_domain=created["dc"],
            target_username=created["name"],
        )
        return UserResponse(**created)
    except audit.DirectoryUserNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except audit.UserAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except audit.AuthenticationServiceError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put(
    "/api/users/{user_id}",
    response_model=UserResponse,
    summary="Update a managed user",
    tags=[USERS],
)
async def update_managed_user(
    user_id: int,
    payload: UserUpdateRequest,
    request: Request,
) -> UserResponse:
    require_local_admin(request)
    set_audit_target(request, resource_type="user", target_user_id=user_id)
    try:
        user = await audit.update_user(
            user_id,
            is_dev=payload.is_dev,
            enabled=payload.enabled,
            password=payload.password,
            group_ids=payload.group_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    set_audit_target(request, target_domain=user["dc"], target_username=user["name"])
    return UserResponse(**user)


@router.post(
    "/api/users/{user_id}/refresh",
    response_model=UserResponse,
    summary="Refresh an Active Directory user profile",
    tags=[USERS],
)
async def refresh_managed_user(user_id: int, request: Request) -> UserResponse:
    require_local_admin(request)
    set_audit_target(request, resource_type="user", target_user_id=user_id)
    try:
        user = await audit.refresh_ad_user(user_id)
    except audit.DirectoryUserNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except audit.AuthenticationServiceError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    set_audit_target(request, target_domain=user["dc"], target_username=user["name"])
    return UserResponse(**user)


@router.delete("/api/users/{user_id}", summary="Delete a managed user", tags=[USERS])
async def delete_managed_user(user_id: int, request: Request) -> dict[str, str]:
    require_local_admin(request)
    set_audit_target(request, resource_type="user", target_user_id=user_id)
    user = await audit.get_user(user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    set_audit_target(
        request,
        target_domain=user["dc"],
        target_username=user["name"],
    )
    if user["is_local_admin"]:
        raise HTTPException(status_code=400, detail="The local administrator cannot be deleted.")
    await audit.delete_user(user_id)
    return {"status": "deleted"}
