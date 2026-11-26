"""Advertiser bot: menus. Ordering flows arrive in phase 1."""

from __future__ import annotations

from aiogram import Bot, F, Router
from aiogram.filters import CommandObject, CommandStart
from aiogram.fsm.context import FSMContext
from aiogram.types import Message, ReplyKeyboardMarkup
from sqlalchemy.ext.asyncio import AsyncSession

from app.bots.common import texts as t
from app.bots.common.keyboards import reply_kb
from app.bots.common.shared import help_text, referral_text, support_text, try_attach_referrer
from app.core.adtypes import AD_TYPES
from app.core.money import format_usdt
from app.db.models import User
from app.services import settings_service as ss


def main_kb() -> ReplyKeyboardMarkup:
    return reply_kb(
        [
            [t.ADV_NEW_ORDER],
            [t.ADV_WALLET, t.ADV_MY_ORDERS],
            [t.ADV_REPORTS, t.ADV_PRICES],
            [t.REFERRAL, t.ADV_MY_CHANNELS],
            [t.HELP, t.SUPPORT],
        ]
    )


def wallet_kb() -> ReplyKeyboardMarkup:
    return reply_kb([[t.TRANSFER, t.BALANCE], [t.CHECK, t.ADV_DEPOSIT], [t.BACK]])


def make_router() -> Router:
    router = Router(name="advertiser")

    @router.message(CommandStart())
    async def start(
        message: Message, command: CommandObject, state: FSMContext, session: AsyncSession, user: User, user_is_new: bool
    ) -> None:
        await state.clear()
        await try_attach_referrer(session, user, user_is_new, command.args)
        await message.answer(
            f"سلام {message.from_user.first_name} 👋\n"
            "به پنل تبلیغ‌دهنده خوش اومدی. از منوی زیر شروع کن:",
            reply_markup=main_kb(),
        )

    @router.message(F.text == t.ADV_WALLET)
    async def wallet_menu(message: Message) -> None:
        await message.answer("👛 کیف پول:", reply_markup=wallet_kb())

    @router.message(F.text == t.ADV_PRICES)
    async def prices(message: Message, session: AsyncSession) -> None:
        lines = ["💲 <b>تعرفه‌ها</b>\n"]
        for code, ad in AD_TYPES.items():
            price = await ss.get(session, "price.per_unit", ad_type=code)
            value = f"{format_usdt(price)} {ad.unit}" if price else "به‌زودی"
            lines.append(f"• {ad.label}: {value}")
        await message.answer("\n".join(lines))

    @router.message(F.text == t.REFERRAL)
    async def referral(message: Message, session: AsyncSession, user: User, bot: Bot) -> None:
        await message.answer(await referral_text(session, user, bot, "referral.percent"))

    @router.message(F.text == t.SUPPORT)
    async def support(message: Message) -> None:
        await message.answer(support_text())

    @router.message(F.text == t.HELP)
    async def help_(message: Message) -> None:
        await message.answer(help_text("advertiser"))

    @router.message(F.text.in_({t.ADV_NEW_ORDER, t.ADV_MY_ORDERS, t.ADV_REPORTS, t.ADV_MY_CHANNELS, t.ADV_DEPOSIT, t.CHECK}))
    async def coming_soon(message: Message) -> None:
        await message.answer(t.COMING_SOON)

    return router
